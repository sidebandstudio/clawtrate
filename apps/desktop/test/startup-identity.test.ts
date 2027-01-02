// The main process's startup with Electron replaced by a recorder: a packaged
// Windows app gives itself the bundle id as its AppUserModelID before it
// creates any window, so its taskbar button is the installer's shortcuts'
// from the first window on. Other platforms and development builds do not.
// No build registers itself for Clawtrate links, and a link the app is given
// reaches only its window, as validated values or as invalid. Once the app
// begins to quit, nothing the system asks opens or raises a window.
import { execFileSync } from "node:child_process";
import type { Bot, ClawtrateState, Store, Task } from "@clawtrate/core";
import type { ComputerHost } from "@clawtrate/engine";
import type { MenuItemConstructorOptions, MessageBoxOptions, Rectangle } from "electron";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { duplexPair } from "node:stream";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { APP_ID } from "../src/main/identity.ts";
import type { windowFrame } from "../src/main/window-frame.ts";
import type * as Sandbox from "../src/setup/sandbox.ts";
import { enginePackageText } from "./fixtures/engine-stand-in.ts";
import type * as LowPower from "../src/main/low-power.ts";

type Listener = (...args: unknown[]) => unknown;
type WindowOptions = NonNullable<ReturnType<typeof windowFrame>>;
/** A frame as the main process sees it: the page it shows, and whether it left the window. */
type FakeFrame = { url: string; detached: boolean };
type FakeContents = {
  mainFrame: FakeFrame;
  isLoadingMainFrame(): boolean;
  executeJavaScript(): Promise<unknown>;
  getZoomFactor(): number;
  send(channel: string, ...data: unknown[]): void;
  emit(name: string, ...args: unknown[]): void;
};
type FakeWindow = {
  bounds: Partial<Rectangle>;
  webContents: FakeContents & { crashed: boolean };
  minimized: boolean;
  visible: boolean;
  fullScreen: boolean;
  focused: boolean;
  closed: boolean;
  close(): void;
  destroy(): void;
  show(): void;
  listeners: Map<string, Listener>;
  /** What stands over the page. */
  contentView: { children: unknown[] };
  accessibleTitle: string;
};

const recorded = vi.hoisted(() => ({
  calls: [] as string[],
  packaged: true,
  /** Whether macOS lets the app control the Mac. */
  trusted: false,
  lock: vi.fn<(...args: unknown[]) => boolean>(),
  computer: undefined as ComputerHost | undefined,
  /** The data folders a refused start under the test runner chose. */
  userData: [] as string[],
  /** Clawtrate ran here before: its engine has a record, and so there are chats to get ready. */
  ranBefore: false,
  /** What the app listens for, the IPC it answers, and the windows it made. */
  events: new Map<string, Listener[]>(),
  handlers: new Map<string, Listener>(),
  windows: [] as FakeWindow[],
  menu: [] as MenuItemConstructorOptions[],
  /** Where the app's own files are: nowhere, unless a test needs one. */
  appPath: "/app",
  tray: null as MenuItemConstructorOptions[] | null,
  trayCount: "",
  trayCreated: 0,
  trayUpdates: 0,
  failTray: false,
  dockVisible: true,
  /** Whether macOS says the app is in front. */
  active: true,
  /** The page's storage was written to the disk. */
  flush: vi.fn(),
  popup: vi.fn(),
  showMenuBar: vi.fn(),
  caption: vi.fn(),
  overlay: undefined as WindowOptions["titleBarOverlay"],
  highContrast: false,
  themeChange: null as (() => void) | null,
  ready: Promise.resolve(),
  engineReady: Promise.resolve(),
  /** Each read and write of the host runtime, its client and its policy. */
  runtimeUse: [] as string[],
  /** The switches that mark a driven app which the launch gave setup, by the app's own check. */
  switchesGiven: [] as string[],
  /** The switches Chromium itself reports (`app.commandLine.hasSwitch`), in any of its forms. */
  chromiumSwitches: [] as string[],
  /** What each window was told to load, in order: `loadURL <url>` or `loadFile <path>`. */
  loads: [] as string[],
  /** Held by a test: the quit's wait for the engine to stop. */
  engineStop: null as Promise<void> | null,
  /** How many times the app asked to quit. */
  quits: 0,
  /** A question that holds the process, and one on a window. */
  ask: vi.fn<() => number>(),
  sheet: vi.fn<(window: object, options: MessageBoxOptions) => Promise<{ response: number }>>(),
  tasks: {} as Record<string, Task[]>,
  /** The engine answers the app, which has read its tasks. */
  tasksRead: false,
  store: null as Store<ClawtrateState> | null,
  /** Each number set on the Dock icon. */
  badges: [] as number[],
  /** What the app asks of its own engine by itself. */
  engineCall: vi.fn<(kind: string, payload: object) => Promise<unknown>>(),
  /** Set by a test: the window's session with the engine. */
  session: null as object | null,
  /** What the app does when macOS posts each of its own notifications. */
  posted: new Map<string, () => void>(),
}));

vi.mock("../src/setup/sandbox.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Sandbox>();
  const { SANDBOX_SWITCHES } = await import("../src/setup/world.ts");
  return {
    ...actual,
    resolveSetupLaunch: vi.fn((options: Parameters<typeof actual.resolveSetupLaunch>[0]) => {
      recorded.switchesGiven = SANDBOX_SWITCHES.filter((name) => options.switches(name));
      return actual.resolveSetupLaunch(options);
    }),
  };
});

// Startup reads no Low Power Mode here: the watch runs no tool, even on a Mac.
vi.mock("../src/main/low-power.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof LowPower>()),
  watchLowPower: () => () => {},
}));

vi.mock("electron", () => {
  const { calls } = recorded;
  // When the app's process began: now, as far as a test's own clock goes.
  process.getCreationTime = () => null;
  class View {
    children: unknown[] = [];
    addChildView = (view: unknown) => void this.children.push(view);
    removeChildView = (view: unknown) =>
      void (this.children = this.children.filter((each) => each !== view));
    setBackgroundColor() {}
    setBackgroundBlur() {}
    setBounds() {}
    setImage() {}
  }
  class BrowserWindow {
    static getFocusedWindow() {
      return null;
    }
    static getAllWindows = () => recorded.windows.filter((each) => !each.closed);
    static fromWebContents = () => null;
    minimized = false;
    visible = false;
    fullScreen = false;
    focused = false;
    bounds: Partial<Rectangle>;
    closed = false;
    accessibleTitle = "";
    contentView = new View();
    listeners = new Map<string, Listener>();
    webContents = {
      mainFrame: { url: "about:blank", detached: false },
      isLoadingMainFrame: () => false,
      executeJavaScript: async (): Promise<unknown> => null,
      getZoomFactor: () => 1,
      crashed: false,
      isCrashed() {
        return this.crashed;
      },
      heard: new Map<string, Listener[]>(),
      send: (channel: string, ...data: unknown[]) =>
        calls.push(`send ${channel}${data.length > 0 ? " with data" : ""}`),
      on(name: string, listener: Listener) {
        this.heard.set(name, [...(this.heard.get(name) ?? []), listener]);
        return this;
      },
      setWindowOpenHandler() {},
      setIgnoreMenuShortcuts: (ignore: boolean) => calls.push(`ignore shortcuts ${ignore}`),
      emit(name: string, ...args: unknown[]) {
        for (const listener of this.heard.get(name) ?? []) listener(...args);
      },
    };
    setMenuBarVisibility = recorded.showMenuBar;
    setTitleBarOverlay = recorded.caption;
    constructor({ x, y, width, height, titleBarOverlay }: Rectangle & WindowOptions) {
      recorded.overlay = titleBarOverlay;
      this.bounds = { x, y, width, height };
      calls.push("window");
      recorded.windows.push(this);
      // As Electron tells the app of each web contents it makes, the window's too.
      for (const listener of recorded.events.get("web-contents-created") ?? [])
        listener({}, this.webContents);
    }
    // Every listener for an event, in the order given, as one.
    on(name: string, listener: Listener) {
      const before = this.listeners.get(name);
      this.listeners.set(
        name,
        before
          ? (...args) => {
              before(...args);
              return listener(...args);
            }
          : listener,
      );
      return this;
    }
    once(name: string, listener: Listener) {
      let done = false;
      return this.on(name, (...args) => {
        if (done) return;
        done = true;
        return listener(...args);
      });
    }
    removeListener() {
      return this;
    }
    // Windows' own messages, by their number.
    hookWindowMessage(message: number, listener: Listener) {
      this.on(`message ${message}`, listener);
    }
    // As the person closes it: the app may keep it, put away.
    close() {
      let kept = false;
      this.listeners.get("close")?.({ preventDefault: () => (kept = true) });
      if (kept) return;
      this.closed = true;
      this.listeners.get("closed")!();
      emit("window-all-closed");
    }
    destroy() {
      this.closed = true;
      this.listeners.get("closed")?.();
      emit("window-all-closed");
    }
    hide() {
      calls.push("hide");
      this.visible = false;
      this.listeners.get("hide")?.();
    }
    isFullScreen() {
      return this.fullScreen;
    }
    setFullScreen(on: boolean) {
      calls.push(`full screen ${on}`);
      this.fullScreen = on;
    }
    isFocused() {
      return this.focused;
    }
    isDestroyed() {
      return this.closed;
    }
    isNormal() {
      return !this.minimized;
    }
    getBounds() {
      return this.bounds;
    }
    getContentBounds() {
      return this.bounds;
    }
    isMinimized() {
      return this.minimized;
    }
    isVisible() {
      return this.visible;
    }
    restore() {
      calls.push("restore");
    }
    show() {
      calls.push("show");
      this.visible = true;
      this.listeners.get("show")?.();
    }
    showInactive() {
      calls.push("showInactive");
      this.visible = true;
      this.listeners.get("show")?.();
    }
    focus() {
      calls.push("focus");
    }
    loadFile(path: string) {
      recorded.loads.push(`loadFile ${path}`);
      return this.loadURL(pathToFileURL(path).href);
    }
    loadURL(url: string) {
      recorded.loads.push(`loadURL ${url}`);
      // An address that isn't a URL loads nothing: the frame stays blank, and nothing commits.
      const href = URL.parse(url)?.href;
      if (href === undefined) return Promise.resolve();
      this.webContents.mainFrame.url = href;
      this.webContents.emit("did-navigate", {}, href, -1, "");
      return Promise.resolve();
    }
  }
  const app = {
    get isPackaged() {
      return recorded.packaged;
    },
    setName: () => calls.push("setName"),
    enableSandbox: () => calls.push("enableSandbox"),
    setAppUserModelId: (id: string) => calls.push(`setAppUserModelId ${id}`),
    setAsDefaultProtocolClient: (scheme: string) =>
      calls.push(`setAsDefaultProtocolClient ${scheme}`),
    getAppPath: () => recorded.appPath,
    getVersion: () => "1.0.0",
    getSystemLocale: () => "en-US",
    getPath: () => dataDir,
    setPath(_name: string, path: string) {
      recorded.userData.push(path);
      if (!recorded.ranBefore) return;
      mkdirSync(join(path, "engine"));
      writeFileSync(join(path, "engine", "record.sqlite"), "");
    },
    whenReady: () => recorded.ready,
    on(name: string, listener: Listener) {
      recorded.events.set(name, [...(recorded.events.get(name) ?? []), listener]);
      return app;
    },
    requestSingleInstanceLock: recorded.lock,
    setActivationPolicy(policy: string) {
      calls.push(`policy ${policy}`);
      recorded.dockVisible = policy === "regular";
    },
    // The app coming in front of the one the person was in: the window's own show and focus say it.
    focus() {},
    isActive: () => recorded.active,
    dock: {
      isVisible: () => recorded.dockVisible,
      hide() {
        recorded.dockVisible = false;
      },
      async show() {
        recorded.dockVisible = true;
      },
      setIcon() {},
      bounce(kind: string) {
        calls.push(`bounce ${kind}`);
      },
    },
    quit() {
      recorded.quits += 1;
    },
    exit: (code: number) => calls.push(`exit ${code}`),
    setBadgeCount: (count: number) => recorded.badges.push(count),
    commandLine: {
      hasSwitch: (name: string) => recorded.chromiumSwitches.includes(name),
      getSwitchValue: () => "",
    },
  };
  return {
    app,
    BrowserWindow,
    View,
    ImageView: View,
    BaseWindow: class {
      isDestroyed() {
        return false;
      }
      showInactive() {}
      destroy() {
        calls.push("closed sheet parent");
      }
    },
    Notification: { isSupported: () => false },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 24, width: 1440, height: 840 } }),
      getAllDisplays: () => [
        { workArea: { x: 0, y: 24, width: 1440, height: 840 } },
        { workArea: { x: -1280, y: 30, width: 1280, height: 720 } },
      ],
    },
    dialog: {
      showMessageBoxSync: recorded.ask,
      showMessageBox: recorded.sheet,
      showErrorBox() {},
    },
    powerMonitor: app,
    // Subscriptions to macOS notifications, as the Low Power Mode and screensaver watches make
    // them: none is posted here.
    systemPreferences: {
      isTrustedAccessibilityClient: () => recorded.trusted,
      getUserDefault: () => false,
      getColor: (name: string) => (name === "window" ? "#000000ff" : "#FFFF00ff"),
      subscribeLocalNotification: () => 0,
      unsubscribeLocalNotification() {},
      subscribeNotification: (name: string, heard: () => void) =>
        recorded.posted.set(name, heard).size,
      unsubscribeNotification() {},
    },
    autoUpdater: app,
    ipcMain: {
      handle: (channel: string, handler: Listener) => recorded.handlers.set(channel, handler),
      on(channel: string, handler: Listener) {
        if (
          [
            "clawtrate:badge",
            "clawtrate:chat-on-screen",
            "clawtrate:computer-keys",
            "clawtrate:copied-theme",
            "clawtrate:storage-written",
            "clawtrate:drafts-changed",
            "clawtrate:drafts-are",
            "clawtrate:unsent",
          ].includes(channel)
        )
          recorded.handlers.set(channel, handler);
      },
    },
    nativeImage: {
      createFromBitmap: () => ({}),
      createFromBuffer: () => ({
        addRepresentation() {},
        setTemplateImage() {},
        resize: () => ({ toPNG: () => Buffer.alloc(0) }),
      }),
    },
    Menu: {
      getApplicationMenu: () => ({
        popup: recorded.popup,
        getMenuItemById: (id: string) =>
          recorded.menu
            .flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []))
            .find((item) => item.id === id),
      }),
      buildFromTemplate: (items: MenuItemConstructorOptions[]) => {
        const listeners = new Map<string, () => void>();
        return Object.defineProperties(items, {
          on: { value: (name: string, listener: () => void) => listeners.set(name, listener) },
          emit: { value: (name: string) => listeners.get(name)?.() },
        });
      },
      setApplicationMenu(items: MenuItemConstructorOptions[] | null) {
        recorded.menu = items ?? [];
      },
    },
    Tray: class {
      constructor() {
        recorded.trayCreated++;
      }
      setTitle(count: string) {
        recorded.trayCount = count;
      }
      setContextMenu(items: MenuItemConstructorOptions[]) {
        if (recorded.failTray) throw new Error("Tray unavailable");
        recorded.tray = items;
        recorded.trayUpdates++;
      }
      destroy() {
        recorded.tray = null;
      }
    },
    nativeTheme: {
      shouldUseDarkColors: false,
      get inForcedColorsMode() {
        return recorded.highContrast;
      },
      on(name: string, listener: () => void) {
        if (name === "updated") recorded.themeChange = listener;
      },
      off(_name: string, listener: () => void) {
        if (recorded.themeChange === listener) recorded.themeChange = null;
      },
    },
    session: {
      defaultSession: {
        setSpellCheckerLanguages() {},
        webRequest: { onBeforeRequest() {} },
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        flushStorageData: recorded.flush,
        resolveProxy: async (url: string) => `PROXY for ${url}`,
      },
    },
    shell: {},
  };
});

// The gateway client is not what this test is about: a runtime that holds nothing,
// and records each use of itself, its client and its policy.
vi.mock("../src/host/runtime.ts", async () => {
  // The engine's state as it is at start, as the real client's is.
  const { createStore, initialState } = await import("@clawtrate/core");
  const watched = <T extends object>(name: string, target: T): T =>
    new Proxy(target, {
      get(object, key, receiver) {
        recorded.runtimeUse.push(`${name}.${String(key)}`);
        return Reflect.get(object, key, receiver);
      },
      set(object, key, value, receiver) {
        recorded.runtimeUse.push(`${name}.${String(key)} =`);
        return Reflect.set(object, key, value, receiver);
      },
    });
  return {
    selectInstance: () => null,
    startHostRuntime: () => {
      const store = createStore<ClawtrateState>({
        ...initialState,
        bots: Object.keys(recorded.tasks).map(
          (id) => ({ id, name: id === "a" ? "Otto" : "Pip" }) as Bot,
        ),
        tasksByBot: recorded.tasks,
        ...(recorded.tasksRead && {
          connection: { ...initialState.connection, status: "connected" as const },
          discovery: {
            ...initialState.discovery,
            tasksRead: { gatewayId: "engine-1", target: 1, connectedAt: 1 },
          },
        }),
      });
      recorded.store = store;
      return Promise.resolve(
        watched("runtime", {
          client: watched("client", {
            get state() {
              return store.get();
            },
            store,
            handlingEvent: () => false,
            call: recorded.engineCall,
            readNow: () => (recorded.tasksRead ? Promise.resolve({}) : null),
            stop() {},
            setSetup() {},
            // The engine's word that a code was redeemed, followed for Connect a phone.
            onDevicePaired: () => () => {},
            // Another device marked as the person's own, said once (#4146).
            onDeviceMarked: () => () => {},
            // Another device that joined as this person, said once.
            onDeviceJoined: () => () => {},
            // What a bot asks of the person's computers, carried out by the app (#3873).
            carryComputers: () => () => {},
            // What a bot asks of the app's own settings, carried out by the app (#3873).
            carryAppSettings: () => () => {},
          }),
          info: {},
          policy: watched("policy", {}),
          ...(recorded.session && { session: () => recorded.session }),
        }),
      );
    },
  };
});

// The engine's process is not what this test is about either: its start is the runtime above, and
// its stop is recorded.
vi.mock("../src/engine/process.ts", async (importOriginal) => {
  const { startHostRuntime } = await import("../src/host/runtime.ts");
  return {
    ...(await importOriginal<object>()),
    startDesktopEngine: ({ computerHost }: { computerHost?: ComputerHost }) => {
      recorded.computer = computerHost;
      return {
        started: recorded.engineReady.then(startHostRuntime as unknown as () => Promise<unknown>),
        stop: async () => {
          recorded.runtimeUse.push("engine.stop");
          await recorded.engineStop;
        },
        pauseRuns: async (on: boolean, _startsOnly?: boolean, holdsAnswers?: boolean) =>
          void recorded.runtimeUse.push(
            `engine.pauseRuns ${on}${holdsAnswers ? " and answers" : ""}`,
          ),
      };
    },
  };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let dataDir: string;

beforeEach(() => {
  recorded.calls.length = 0;
  recorded.lock.mockReset().mockReturnValue(true);
  recorded.computer = undefined;
  recorded.events.clear();
  recorded.handlers.clear();
  recorded.windows.length = 0;
  recorded.menu = [];
  recorded.appPath = "/app";
  recorded.tray = null;
  recorded.trayCount = "";
  recorded.trayCreated = 0;
  recorded.trayUpdates = 0;
  recorded.failTray = false;
  recorded.dockVisible = true;
  recorded.popup.mockClear();
  recorded.showMenuBar.mockClear();
  recorded.caption.mockClear();
  recorded.overlay = undefined;
  recorded.highContrast = false;
  recorded.themeChange = null;
  recorded.ready = Promise.resolve();
  recorded.engineReady = Promise.resolve();
  recorded.runtimeUse.length = 0;
  recorded.chromiumSwitches.length = 0;
  recorded.loads.length = 0;
  recorded.engineStop = null;
  recorded.quits = 0;
  recorded.ranBefore = false;
  recorded.active = true;
  recorded.ask.mockReset().mockReturnValue(0);
  recorded.sheet.mockReset();
  recorded.tasks = {};
  recorded.tasksRead = false;
  recorded.store = null;
  recorded.badges.length = 0;
  recorded.session = null;
  recorded.posted.clear();
  dataDir = mkdtempSync(join(tmpdir(), "clawtrate-startup-"));
  vi.stubEnv("CLAWTRATE_DATA_DIR", dataDir);
  vi.stubEnv("CLAWTRATE_SCREENSHOT", "");
  vi.resetModules();
});

afterEach(async () => {
  // A quit under way asks again a turn after what it waits for: that belongs to its own test.
  for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve));
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
  for (const dir of recorded.userData.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The hidden page may be loaded before the host is ready to accept commands. */
async function startUp(os: NodeJS.Platform, packaged: boolean): Promise<string[]> {
  Object.defineProperty(process, "platform", { ...platform, value: os });
  recorded.packaged = packaged;
  recorded.handlers.clear();
  await import("../src/main/index.ts");
  await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
  return [...recorded.calls];
}

it("connects to other computers only through the check, which looks in the launch's own folder", async () => {
  const same = vi.spyOn(await import("../src/host/same-computer.ts"), "dialSameComputer");
  const computers = vi.spyOn(await import("../src/host/other-computer.ts"), "withOtherComputer");
  const asked = vi.spyOn((await import("electron")).app, "getPath");
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  await startUp("darwin", true);
  await vi.waitFor(() => expect(computers).toHaveBeenCalledOnce());
  expect(same).toHaveBeenCalledOnce();
  expect(computers.mock.calls[0]![0].open).toBe(same.mock.results[0]!.value);
  expect(basename(same.mock.calls[0]![0].home)).toBe("background-engine");
  expect(asked.mock.calls.map(([name]) => name)).not.toContain("home");
});

it("#4124: says where it runs to every engine by the launch's own folder, though it looks for none", async () => {
  const beside = vi.spyOn(await import("../src/host/same-computer.ts"), "runsBeside");
  const computers = vi.spyOn(await import("../src/host/other-computer.ts"), "withOtherComputer");
  const machines = vi.spyOn(await import("../src/host/machines.ts"), "withMachines");
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  await startUp("darwin", true);
  await vi.waitFor(() => expect(machines).toHaveBeenCalledOnce());
  expect(beside).toHaveBeenCalledOnce();
  expect(basename(beside.mock.calls[0]![0].home)).toBe("background-engine");
  const runsHere = beside.mock.results[0]!.value;
  expect(computers.mock.calls[0]![0].runsHere).toBe(runsHere);
  expect(machines.mock.calls[0]![0].runsHere).toBe(runsHere);
});

describe("this Mac's background engine as the app starts", () => {
  /** A start with the look switched on; `person`: as a person's own launch, which alone looks. */
  async function switchedOn(packaged: boolean, person = false, joined = false) {
    const { startHostRuntime } = await import("../src/host/runtime.ts");
    const runtime = await (startHostRuntime as unknown as () => Promise<object>)();
    const stop = vi.fn(async () => {});
    type Given = { home: string; own: string; store: unknown; helper: string | undefined };
    const openThisMac = vi.fn(async ({ store }: Given) => ({
      status: () => ({ engine: { state: "open" }, joined, offer: null }),
      shown: () => ({ state: "open", app: joined ? "on" : "beside" }),
      engineId: "engine",
      follow: () => {},
      engine: joined
        ? {
            started: Promise.resolve(
              Object.assign(runtime, {
                joined: { engineId: "engine", device: () => "device", computer: () => "this Mac" },
              }),
            ),
            stop,
          }
        : null,
      store: { ...(store as object) },
      left: () => {},
      attach: () => {},
      quit: async () => {},
    }));
    vi.doMock("../src/host/this-mac.ts", () => ({ openThisMac }));
    vi.doMock("../src/engine/mode.ts", async (importOriginal) => ({
      ...(await importOriginal<object>()),
      JOINS_THIS_MAC: true,
      ...(person && { joinsThisMac: (on: boolean) => on }),
    }));
    // As a packaged app has it.
    Object.defineProperty(process, "resourcesPath", {
      value: "/nowhere/Contents/Resources",
      configurable: true,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(process, "resourcesPath");
      vi.doUnmock("../src/host/this-mac.ts");
      vi.doUnmock("../src/engine/mode.ts");
      vi.restoreAllMocks();
    });
    const { app } = await import("electron");
    const asked = vi.spyOn(app, "getPath");
    const engine = vi.spyOn(await import("../src/engine/process.ts"), "startDesktopEngine");
    await startUp("darwin", packaged);
    return { openThisMac, asked: () => asked.mock.calls.map(([name]) => name), engine, stop };
  }

  it.each([true, false])(
    "#4124: a start under the test runner never looks for it, even switched on (packaged: %s)",
    async (packaged) => {
      const { openThisMac, asked, engine } = await switchedOn(packaged);
      expect(openThisMac).not.toHaveBeenCalled();
      expect(asked()).not.toContain("home");
      expect(engine).toHaveBeenCalledOnce();
    },
  );

  it("#4124: the look comes before the app's own engine starts, which it then does with none to join", async () => {
    const computers = vi.spyOn(await import("../src/host/other-computer.ts"), "withOtherComputer");
    const { openThisMac, engine } = await switchedOn(true, true);
    expect(openThisMac).toHaveBeenCalledOnce();
    const [{ home, own, helper }] = openThisMac.mock.calls[0]!;
    expect(helper).toBe("/nowhere/Contents/Helpers/ClawtrateEngineLauncher");
    // Still this run's own folder: only a person's own launch is given the real one.
    expect(basename(home)).toBe("background-engine");
    expect(engine).toHaveBeenCalledOnce();
    expect(engine.mock.calls[0]![0]).toMatchObject({ home: own });
    expect(openThisMac).toHaveBeenCalledBefore(engine);
    // The other computers keep to its list, and tell it of each one removed.
    const { store, left } = await openThisMac.mock.results[0]!.value;
    expect(computers.mock.calls[0]![0].store).toBe(store);
    expect(computers.mock.calls[0]![0].left).toBe(left);
  });

  it.each([true, false])(
    "#7244: notifications know if the app joined an engine that stays running at Quit (joined: %s)",
    async (joined) => {
      const start = vi.spyOn(await import("../src/main/notifications.ts"), "startNotifications");
      onTestFinished(() => start.mockRestore());
      await switchedOn(true, true, joined);
      await vi.waitFor(() => expect(start).toHaveBeenCalled());
      expect(start.mock.calls[0]![0].joined).toBe(joined);
    },
  );

  it("#4124: with one joined the app's own engine isn't started, the menu bar has Clawtrate, and a quit asks nothing", async () => {
    recorded.tasks = { a: [{ key: "one", botId: "a", status: "running" } as Task] };
    const { engine, stop } = await switchedOn(true, true, true);
    expect(engine).not.toHaveBeenCalled();
    // It isn't answering here, so it may have bots to tell of.
    expect(recorded.tray?.at(-1)?.label).toBe("Quit and stop notifications on this Mac");
    emit("before-quit", { preventDefault: vi.fn() });
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(recorded.ask).not.toHaveBeenCalled();
  });
});

it("#3837: the update handlers are there as the page loads, and an early ask waits for the updater", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  recorded.packaged = true;
  const held = Promise.withResolvers<void>();
  const info = await import("../src/main/update/build-info.ts");
  const start = info.startDesktopUpdates;
  vi.spyOn(info, "startDesktopUpdates").mockImplementation(async (...args) => {
    await held.promise;
    return start(...args);
  });
  onTestFinished(() => {
    held.resolve();
    vi.restoreAllMocks();
  });
  await import("../src/main/index.ts");
  await vi.waitFor(() => expect(recorded.loads.length).toBeGreaterThan(0));
  // The page is loading and the updater hasn't started: the handler is there, and waits for it.
  expect(recorded.handlers.has("clawtrate:update:get")).toBe(true);
  let answered: unknown;
  void Promise.resolve(recorded.handlers.get("clawtrate:update:get")!({})).then((snapshot) => {
    answered = snapshot;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(answered).toBeUndefined();
  held.resolve();
  await vi.waitFor(() => expect(answered).toMatchObject({ state: expect.anything() }));
});

it("#5276: on a Mac the updater is told whether installing asks for a password", async () => {
  const { DesktopUpdateService } = await import("../src/main/update/service.ts");
  const start = vi.spyOn(DesktopUpdateService, "start");
  onTestFinished(() => {
    start.mockRestore();
    Reflect.deleteProperty(process, "resourcesPath");
  });
  await startUp("darwin", true);
  await vi.waitFor(() => expect(start).toHaveBeenCalled());
  // An app nobody can write to: there is none there.
  Object.defineProperty(process, "resourcesPath", { value: "/nowhere/a/b", configurable: true });
  expect(start.mock.calls[0]![0].asksPassword?.()).toBe(true);
});

it("#9507: on a Mac the updater looks for room to unpack in the folder macOS unpacks an update in", async () => {
  const { DesktopUpdateService } = await import("../src/main/update/service.ts");
  const start = vi.spyOn(DesktopUpdateService, "start");
  const look = vi.spyOn(await import("../src/main/update-room.ts"), "roomToUnpack");
  onTestFinished(() => {
    start.mockRestore();
    look.mockRestore();
  });
  await startUp("darwin", true);
  await vi.waitFor(() => expect(start).toHaveBeenCalled());
  const { hasRoom } = start.mock.calls[0]![0];
  const file = { path: "app.zip", size: 5 } as Parameters<NonNullable<typeof hasRoom>>[0];
  look.mockResolvedValueOnce(true);
  expect(await hasRoom!(file)).toBe(true);
  look.mockResolvedValueOnce(false);
  expect(await hasRoom!(file)).toBe("full");
  expect(look).toHaveBeenLastCalledWith(
    expect.objectContaining({ file, caches: join(userInfo().homedir, "Library", "Caches") }),
  );
});

it("#8656: the updater asks the system which proxy an address goes through", async () => {
  const { DesktopUpdateService } = await import("../src/main/update/service.ts");
  const start = vi.spyOn(DesktopUpdateService, "start");
  onTestFinished(() => start.mockRestore());
  await startUp("win32", true);
  await vi.waitFor(() => expect(start).toHaveBeenCalled());
  const asked = start.mock.calls[0]![0].findProxy?.(new URL("https://feed.example/feed.json"));
  expect(await asked).toBe("PROXY for https://feed.example/feed.json");
});

it("passes the build's engine package to Machines at startup", async () => {
  const pkg = enginePackageText("0.2.0");
  vi.stubGlobal("__CLAWTRATE_ENGINE_PACKAGE__", pkg);
  const machines = vi.spyOn(await import("../src/host/machines.ts"), "withMachines");
  try {
    await startUp("darwin", true);
    expect(machines.mock.calls[0]?.[0].pkg).toEqual(JSON.parse(pkg));
  } finally {
    machines.mockRestore();
    vi.unstubAllGlobals();
  }
});

describe("the AppUserModelID at startup", () => {
  it("is the bundle id in a packaged Windows app, set before any window is created", async () => {
    const calls = await startUp("win32", true);
    const set = calls.indexOf(`setAppUserModelId ${APP_ID}`);
    expect(set).toBeGreaterThanOrEqual(0);
    expect(set).toBeLessThan(calls.indexOf("window"));
    expect(calls.filter((call) => call.startsWith("setAppUserModelId"))).toHaveLength(1);
  });

  it("is left to Electron in a development build on Windows", async () => {
    const calls = await startUp("win32", false);
    expect(calls.some((call) => call.startsWith("setAppUserModelId"))).toBe(false);
  });

  it("is not set on macOS or Linux", async () => {
    for (const os of ["darwin", "linux"] as const) {
      recorded.calls.length = 0;
      vi.resetModules();
      const calls = await startUp(os, true);
      expect(calls.some((call) => call.startsWith("setAppUserModelId"))).toBe(false);
    }
  });
});

const GATEWAY = "ab".repeat(32);
const link = (text: string) => `clawtrate://chat?bot=marlow&gateway=${GATEWAY}&text=${text}`;
const valid = (id: number, text: string) => ({
  id,
  status: "valid",
  link: { bot: "marlow", gateway: GATEWAY, text },
});

/** Each listener the app gave for `name`, called with these arguments. */
function emit(name: string, ...args: unknown[]): void {
  for (const listener of recorded.events.get(name) ?? []) listener(...args);
}

/** What a caller gets when it asks the main process for the waiting link, from these contents and frame. */
function take(sender: object, senderFrame: FakeFrame | null): unknown {
  return recorded.handlers.get("clawtrate:link:take")!({ sender, senderFrame });
}

/** The ask of the page in this window's top frame. */
const fromPage = (window: FakeWindow) => take(window.webContents, window.webContents.mainFrame);

/**
 * The window's top frame commits a new document at `url`, as a navigation does: in the same
 * frame, or in a new one that takes its place while the old one is left `detached` or not.
 */
function commit(window: FakeWindow, url: string, frame?: { detachOld: boolean }): FakeFrame {
  const old = window.webContents.mainFrame;
  if (frame) {
    old.detached = frame.detachOld;
    window.webContents.mainFrame = { url, detached: false };
  }
  window.webContents.mainFrame.url = url;
  window.webContents.emit("did-navigate", {}, url, -1, "");
  return old;
}

/** The page changes its own address, as `history.pushState` does: no new document commits. */
function moveWithin(window: FakeWindow, url: string): void {
  window.webContents.mainFrame.url = url;
  window.webContents.emit("did-navigate-in-page", {}, url, true, 1, 1);
}

/** The renderer's page, as the main process names it: `apps/desktop/src/renderer/index.html`. */
const PAGE = pathToFileURL(join(import.meta.dirname, "../src/renderer/index.html")).href;

/** The ask of this window's top frame while it shows `url`, which it then leaves again. */
function fromUrl(window: FakeWindow, url: string): unknown {
  const frame = window.webContents.mainFrame;
  const page = frame.url;
  frame.url = url;
  try {
    return fromPage(window);
  } finally {
    frame.url = page;
  }
}

/** A start as `os`, packaged unless said, launched with these arguments, until its window exists. */
async function startWith(
  os: NodeJS.Platform,
  args: string[],
  packaged = true,
): Promise<FakeWindow> {
  const argv = process.argv;
  process.argv = ["C:/app/Clawtrate.exe", ...args];
  try {
    await startUp(os, packaged);
  } finally {
    process.argv = argv;
  }
  return recorded.windows[0]!;
}

it("#3461: reading the state while a batch is waiting keeps the change for the open window", async () => {
  const window = await startWith("darwin", []);
  const sender = window.webContents;
  const send = vi.spyOn(sender, "send");
  const hello = () => recorded.handlers.get("clawtrate:hello")!({ sender });
  const change = (botId: string) =>
    recorded.store!.update((state) => ({ ...state, tasksByBot: { [botId]: [] } }));
  vi.useFakeTimers();
  try {
    await hello();
    change("a");
    await hello();
    vi.advanceTimersByTime(20);
    expect(send).toHaveBeenCalledWith(
      "clawtrate:state-patch",
      {
        tasksByBot: { set: { a: [] } },
      },
      expect.any(String),
    );
    // A reload takes its own initial snapshot and receives only changes since then.
    send.mockClear();
    commit(window, PAGE);
    change("b");
    vi.advanceTimersByTime(20);
    expect(send).not.toHaveBeenCalled();
    await hello();
    change("c");
    vi.advanceTimersByTime(20);
    expect(send).toHaveBeenCalledWith(
      "clawtrate:state-patch",
      {
        tasksByBot: { set: { c: [] }, del: ["b"] },
      },
      expect.any(String),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("#312: Windows starts with one title row in the saved light theme and keeps its menu commands", async () => {
  writeFileSync(join(dataDir, "window-background"), "#F4F7FB");
  const win = await startWith("win32", []);
  expect(recorded.showMenuBar.mock.calls).toEqual([[false]]);
  expect(recorded.menu.length).toBeGreaterThan(0);
  expect(recorded.overlay).toEqual({ color: "#f4f7fb", symbolColor: "#111213", height: 40 });
  win.webContents.emit("did-change-theme-color", {}, "#0B0C0D");
  expect(recorded.caption).toHaveBeenLastCalledWith({ color: "#0b0c0d", symbolColor: "#f3f3f2" });
  commit(win, PAGE);
  expect(recorded.showMenuBar.mock.calls).toEqual([[false]]);
});

it("#312: Windows uses high contrast from the first frame and restores the latest row colour", async () => {
  recorded.highContrast = true;
  const win = await startWith("win32", []);
  const contrast = { color: "#000000", symbolColor: "#ffff00" };
  expect(recorded.overlay).toEqual({ ...contrast, height: 40 });
  win.webContents.emit("did-change-theme-color", {}, "#F6F6F5");
  expect(recorded.caption).toHaveBeenLastCalledWith(contrast);
  win.webContents.emit("did-change-theme-color", {}, null);
  recorded.highContrast = false;
  recorded.themeChange?.();
  expect(recorded.caption).toHaveBeenLastCalledWith({ color: "#f6f6f5", symbolColor: "#111213" });
});

it("F-523: F10 and Alt open the Windows menu before startup, on failure and after reload", async () => {
  const win = await startWith("win32", []);
  const { webContents } = win;
  const loading = vi.spyOn(webContents, "isLoadingMainFrame").mockReturnValue(true);
  const measure = vi.spyOn(webContents, "executeJavaScript");
  const event = { preventDefault: vi.fn() };
  const press = (key: string) => {
    for (const type of ["keyDown", "keyUp"])
      webContents.emit("before-input-event", event, { type, key });
  };
  const fallback = { window: win, x: 0, y: 40, sourceType: "keyboard" };
  press("F10");
  expect(recorded.popup).toHaveBeenCalledWith(fallback);
  expect(measure).not.toHaveBeenCalled();
  loading.mockReturnValue(false);
  measure.mockRejectedValueOnce(new Error("page failed"));
  press("Alt");
  await vi.waitFor(() => expect(recorded.popup).toHaveBeenCalledTimes(2));
  expect(recorded.popup).toHaveBeenLastCalledWith(fallback);
  commit(win, PAGE);
  measure.mockResolvedValueOnce({ x: 72, y: 20, keyboard: true });
  vi.spyOn(webContents, "getZoomFactor").mockReturnValue(2);
  press("F10");
  await vi.waitFor(() => expect(recorded.popup).toHaveBeenCalledTimes(3));
  expect(recorded.popup).toHaveBeenLastCalledWith({ ...fallback, x: 144 });
  expect(event.preventDefault).toHaveBeenCalledTimes(3);
  expect(recorded.showMenuBar.mock.calls).toEqual([[false]]);
});

it("F-523: a late menu button measurement cannot reopen the menu or follow a reload", async () => {
  const win = await startWith("win32", []);
  const { webContents } = win;
  const measure = vi.spyOn(webContents, "executeJavaScript");
  const event = { preventDefault: vi.fn() };
  vi.useFakeTimers();
  try {
    for (const cancel of ["timeout", "navigation", "reload", "click", "blur", "close"]) {
      const late = Promise.withResolvers<unknown>();
      measure.mockReturnValueOnce(late.promise);
      webContents.emit("before-input-event", event, { type: "keyDown", key: "F10" });
      if (cancel === "navigation")
        webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
      if (cancel === "reload") commit(win, PAGE);
      if (cancel === "click") webContents.emit("before-mouse-event", {}, { type: "mouseDown" });
      if (cancel === "blur") win.listeners.get("blur")!();
      if (cancel === "close") win.closed = true;
      await vi.advanceTimersByTimeAsync(1000);
      expect(recorded.popup).toHaveBeenCalledTimes(1);
      late.resolve({ x: 4, y: 36, keyboard: true });
      await vi.runAllTimersAsync();
      expect(recorded.popup).toHaveBeenCalledTimes(1);
    }
  } finally {
    vi.useRealTimers();
  }
});

it("#312: keys meant for the opening Windows menu never send a draft or close a dialog", async () => {
  const { webContents } = await startWith("win32", []);
  const late = Promise.withResolvers<unknown>();
  const measure = vi.spyOn(webContents, "executeJavaScript").mockReturnValueOnce(late.promise);
  const down = (key: string) => {
    const event = { preventDefault: vi.fn() };
    webContents.emit("before-input-event", event, { type: "keyDown", key });
    return event.preventDefault.mock.calls.length;
  };
  vi.useFakeTimers();
  try {
    expect(down("F10")).toBe(1);
    expect(down("Enter")).toBe(1);
    expect(down("ArrowDown")).toBe(1);
    expect(down("Escape")).toBe(1);
    expect(down("Enter")).toBe(0);
    late.resolve({ x: 4, y: 36, keyboard: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(recorded.popup).not.toHaveBeenCalled();
    expect(measure).toHaveBeenCalledTimes(1);
    expect(down("F10")).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(recorded.popup).toHaveBeenCalledTimes(1);
    expect(down("Enter")).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("#312: Windows never carries a held Alt across a document commit", async () => {
  const win = await startWith("win32", []);
  const event = { preventDefault: vi.fn() };
  win.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  win.webContents.emit("before-input-event", event, { type: "keyDown", key: "Alt" });
  commit(win, PAGE);
  win.webContents.emit("before-input-event", event, { type: "keyUp", key: "Alt" });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(recorded.popup).not.toHaveBeenCalled();
});

it.each([
  ["darwin", "before-quit"],
  ["darwin", "before-quit-for-update"],
  ["darwin", "shutdown"],
  ["win32", "before-quit"],
] as const)(
  "#5865: what was typed is on the disk before the app ends, on %s at %s",
  async (os, event) => {
    await startWith(os, []);
    recorded.flush.mockClear();
    if (event === "before-quit") quit();
    else emit(event);
    expect(recorded.flush).toHaveBeenCalled();
  },
);

it.each([
  ["darwin", "before-quit"],
  ["darwin", "before-quit-for-update"],
  ["darwin", "shutdown"],
  ["win32", "before-quit"],
] as const)(
  "#6853: the second copy of an unsent message has the last words before the app ends, on %s at %s",
  async (os, event) => {
    const { webContents } = await startWith(os, []);
    const own = { sender: webContents, senderFrame: webContents.mainFrame };
    const change = (value: string, by: object = own) =>
      recorded.handlers.get("clawtrate:drafts-changed")!(
        by,
        [{ name: "clawtrate.draft.engine:e1|t1", value }],
        false,
      );
    recorded.handlers.get("clawtrate:drafts-are")!(own, { id: null, drafts: [], aside: false });
    change("Water the beds");
    // Another page has no say in it, and isn't told what is there.
    const other = { ...own, senderFrame: { ...own.senderFrame } };
    change("Not the app's", other);
    const ask = recorded.handlers.get("clawtrate:draft-copy")!;
    await expect(ask(other)).rejects.toThrow();
    if (event === "before-quit") quit();
    else emit(event);
    const text = readFileSync(join(dataDir, "unsent-words", "words"), "utf8");
    expect(text).toContain("Water the beds");
    expect(text).not.toContain("Not the app's");
    expect(await ask(own)).toMatchObject({
      drafts: [["clawtrate.draft.engine:e1|t1", "Water the beds"]],
    });
  },
);

it("#6863: a page's head gets the theme in the second copy at once, and no other frame does", async () => {
  const body = JSON.stringify({
    id: "a",
    drafts: [["clawtrate.draft.engine:e1|t1", "Water the beds"]],
    themes: [["clawtrate.theme", "light"]],
  });
  const sha256 = createHash("sha256").update(body).digest("hex");
  mkdirSync(join(dataDir, "unsent-words"));
  writeFileSync(join(dataDir, "unsent-words", "words"), `${JSON.stringify({ sha256 })}\n${body}`);
  const { webContents } = await startWith("darwin", []);
  const asked = (senderFrame: unknown) => {
    const event = { sender: webContents, senderFrame, returnValue: undefined as unknown };
    recorded.handlers.get("clawtrate:copied-theme")!(event);
    return event.returnValue;
  };
  expect(asked(webContents.mainFrame)).toEqual({ id: "a", theme: "light", paint: null });
  expect(asked({ ...webContents.mainFrame })).toBeNull();
});

it("#5865: the app page's word that it wrote something puts it on the disk soon, and no other page's does", async () => {
  const { webContents } = await startWith("darwin", []);
  const wrote = recorded.handlers.get("clawtrate:storage-written")!;
  const own = { sender: webContents, senderFrame: webContents.mainFrame };
  recorded.flush.mockClear();
  vi.useFakeTimers();
  try {
    wrote({ ...own, senderFrame: { ...own.senderFrame } });
    vi.advanceTimersByTime(10_000);
    expect(recorded.flush).not.toHaveBeenCalled();
    wrote(own);
    vi.advanceTimersByTime(1_000);
    expect(recorded.flush).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("#5864: a message about to leave its box is put on the disk at once, by the app page's word alone", async () => {
  const { webContents } = await startWith("darwin", []);
  const wrote = recorded.handlers.get("clawtrate:storage-written")!;
  const own = { sender: webContents, senderFrame: webContents.mainFrame };
  recorded.flush.mockClear();
  wrote({ ...own, senderFrame: { ...own.senderFrame } }, true);
  expect(recorded.flush).not.toHaveBeenCalled();
  wrote(own, true);
  expect(recorded.flush).toHaveBeenCalledOnce();
});

it("#312: only the active app page can keep F10 for the controlled computer until reload", async () => {
  const win = await startWith("win32", []);
  const { webContents } = win;
  const focus = recorded.handlers.get("clawtrate:computer-keys")!;
  const own = { sender: webContents, senderFrame: webContents.mainFrame };
  const down = (key: string, type = "keyDown") => {
    const event = { preventDefault: vi.fn() };
    webContents.emit("before-input-event", event, { type, key });
    return event.preventDefault.mock.calls.length;
  };
  vi.spyOn(webContents, "isLoadingMainFrame").mockReturnValue(true);
  focus({ ...own, senderFrame: { ...own.senderFrame } }, true);
  focus(own, "true");
  expect(down("F10")).toBe(1);
  focus(own, true);
  expect(down("F10")).toBe(0);
  expect(down("Alt")).toBe(0);
  expect(down("Alt", "keyUp")).toBe(1);
  focus(own, false);
  expect(down("F10")).toBe(1);
  focus(own, true);
  commit(win, PAGE);
  expect(down("F10")).toBe(1);
  expect(recorded.popup).toHaveBeenCalledTimes(4);
});

it("F-523: a missing button or a different document leaves only the native menu", async () => {
  const win = await startWith("win32", []);
  const { webContents } = win;
  const measure = vi.spyOn(webContents, "executeJavaScript");
  const send = vi.spyOn(webContents, "send");
  const press = () =>
    webContents.emit(
      "before-input-event",
      { preventDefault() {} },
      { type: "keyDown", key: "F10" },
    );
  press();
  await vi.waitFor(() => expect(recorded.popup).toHaveBeenCalledTimes(1));
  commit(win, "about:blank");
  press();
  expect(measure).toHaveBeenCalledTimes(1);
  // The page may be told of its notifications meanwhile, once startup has read their file.
  const keys = send.mock.calls.filter(([channel]) => channel === "clawtrate:window-menu-key");
  expect(keys).toHaveLength(1);
  expect(recorded.popup).toHaveBeenCalledTimes(2);
  for (const [options] of recorded.popup.mock.calls)
    expect(options).toEqual({ window: win, x: 0, y: 40, sourceType: "keyboard" });
});

it("F-523: Alt with a click in an isolated preview leaves the menu closed", async () => {
  const { webContents } = await startWith("win32", []);
  const send = vi.spyOn(webContents, "send");
  const event = { preventDefault: vi.fn() };
  const alt = (type: string) => webContents.emit("before-input-event", event, { type, key: "Alt" });
  alt("keyDown");
  // A frame in its own process sends before-mouse-event without input-event.
  webContents.emit("before-mouse-event", event, { type: "mouseDown" });
  webContents.emit("before-mouse-event", event, { type: "mouseUp" });
  alt("keyUp");
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();

  alt("keyDown");
  alt("keyUp");
  expect(send.mock.calls).toEqual([["clawtrate:window-menu-key"]]);
});

it("#3721: commands and file bytes from an old window snapshot cannot reach the new engine", async () => {
  const window = await startWith("darwin", []);
  const sender = window.webContents;
  const { origin } = (await recorded.handlers.get("clawtrate:hello")!({ sender })) as {
    origin: string;
  };
  const send = recorded.handlers.get("clawtrate:command")!;
  const attach = recorded.handlers.get("clawtrate:attach")!;
  recorded.store!.update((state) => ({
    ...state,
    connection: { ...state.connection, gatewayId: "different" },
  }));
  await expect(send({ sender }, { type: "openSession", key: "same" }, origin)).rejects.toThrow();
  expect(() =>
    attach({ sender }, { name: "a.txt", type: "text/plain", data: new ArrayBuffer(1) }, origin),
  ).toThrow();
});

it("#4249: a Google sign-in is looked at again on a new page, a closed window, and each change of its own engine and of the computer shown", async () => {
  const commands = await import("../src/main/google-commands.ts");
  const machines = await import("../src/host/machines.ts");
  const { googleCommands } = commands;
  const { withMachines } = machines;
  const check = vi.fn();
  vi.spyOn(commands, "googleCommands").mockImplementation((side) => ({
    ...googleCommands(side),
    check,
  }));
  /** What listens to the computer shown: kept here, apart from what listens to the app's engine. */
  const toShown: unknown[] = [];
  vi.spyOn(machines, "withMachines").mockImplementation(async (options) => {
    const made = await withMachines(options);
    const { store } = made.client;
    const { subscribe } = store;
    vi.spyOn(store, "subscribe").mockImplementation((listener) => {
      if (listener !== check) return subscribe.call(store, listener);
      toShown.push(listener);
      return () => {};
    });
    return made;
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const window = await startWith("darwin", []);
  await vi.waitFor(() => expect(toShown).toEqual([check]));
  const looks = (change: () => void) => {
    check.mockClear();
    change();
    return check.mock.calls.length;
  };
  expect(
    looks(() =>
      recorded.store!.update((state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: "different" },
      })),
    ),
  ).toBe(1);
  expect(looks(() => commit(window, PAGE))).toBe(1);
  expect(looks(() => close(window))).toBe(1);
});

it("#4124: a page that reloads, crashes or goes leaves the change to the computers it pressed for", async () => {
  const machines = await import("../src/host/machines.ts");
  const { withMachines } = machines;
  let leave = vi.fn();
  vi.spyOn(machines, "withMachines").mockImplementation(async (options) => {
    const made = await withMachines(options);
    leave = vi.spyOn(made.setup, "leave");
    return made;
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const window = await startWith("darwin", []);
  leave.mockClear();
  commit(window, PAGE);
  expect(leave).toHaveBeenCalledTimes(1);
  moveWithin(window, `${PAGE}#here`);
  expect(leave).toHaveBeenCalledTimes(1);
  window.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  expect(leave).toHaveBeenCalledTimes(2);
  window.webContents.emit("destroyed");
  expect(leave).toHaveBeenCalledTimes(3);
});

it("#4249: a Google command from an old window snapshot is answered with a kind", async () => {
  const { webContents: sender } = await startWith("darwin", []);
  const send = recorded.handlers.get("clawtrate:command")!;
  const stamp = { gatewayId: "engine", target: 1, hello: 1 };
  for (const command of [
    { type: "googleSignIn", stamp, ask: { kind: "connect", groups: ["mail"] } },
    { type: "googleSignInCancel", stamp },
    { type: "googleRemovalAsk", stamp, connectionId: "desk", action: "forget", reviewed: 1 },
    { type: "googleRemovalAnswer", id: "question", yes: true },
  ])
    expect(await send({ sender }, command, "an old page's")).toEqual({ kind: "failed" });
});

it("F-735: the installed menu sends one shortcut per click and leaves typed commands to the page", async () => {
  const { webContents } = await startWith("darwin", []);
  const send = vi.spyOn(webContents, "send");
  const items = recorded.menu.flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []));
  for (const label of ["Settings…", "New Task"]) {
    const item = items.find((entry) => entry.label === label)!;
    (item.click as () => void)();
  }
  expect(send.mock.calls).toEqual([
    ["clawtrate:shortcut", { key: ",", code: "Comma", metaKey: true, ctrlKey: false }],
    ["clawtrate:shortcut", { key: "t", code: "KeyT", metaKey: true, ctrlKey: false }],
  ]);
  recorded.calls.length = 0;
  for (const key of [",", "t", "c"])
    webContents.emit("before-input-event", {}, { key, meta: true });
  expect(recorded.calls).toEqual([
    "ignore shortcuts true",
    "ignore shortcuts true",
    "ignore shortcuts false",
  ]);
});

describe("Clawtrate links at startup", () => {
  it("F-248: no build registers itself for them", async () => {
    for (const [os, packaged] of [
      ["win32", true],
      ["linux", true],
      ["darwin", true],
      ["darwin", false],
      ["win32", false],
      ["linux", false],
    ] as const) {
      recorded.calls.length = 0;
      vi.resetModules();
      const calls = await startUp(os, packaged);
      expect(
        calls.some((call) => call.startsWith("setAsDefaultProtocolClient")),
        `${os}, packaged: ${packaged}`,
      ).toBe(false);
    }
  });

  it("F-248: what follows `--` gives the app no switch, so a split link can't make a launch automated", async () => {
    const split = ["--use-mock-keychain", "--remote-debugging-port=0", "--inspect"];
    await startWith("win32", ["--", link("Hi"), ...split, "--clawtrate-setup-sandbox=C:/x"]);
    expect(recorded.switchesGiven).toEqual([]);
    recorded.calls.length = 0;
    vi.resetModules();
    await startWith("win32", ["--use-mock-keychain", "--", link("Hi")]);
    expect(recorded.switchesGiven, "a switch before `--` still counts").toEqual([
      "use-mock-keychain",
    ]);
  });

  it("F-248: a switch Chromium reads in another form, such as one hyphen on Windows, still counts", async () => {
    // Only Chromium knows the forms it reads: the arguments give it no `--` form to find.
    await startWith("win32", ["-use-mock-keychain", "--", link("Hi")]);
    expect(recorded.switchesGiven, "nothing reports it").toEqual([]);
    recorded.calls.length = 0;
    vi.resetModules();
    recorded.chromiumSwitches.push("use-mock-keychain");
    await startWith("win32", ["-use-mock-keychain", "--", link("Hi")]);
    expect(recorded.switchesGiven, "Chromium reports it").toEqual(["use-mock-keychain"]);
  });

  it("F-248: the link a launch was given waits for the window, which alone takes it, once", async () => {
    const window = await startWith("win32", ["--allow-file-access-from-files", "--", link("Hi")]);
    expect(recorded.calls).not.toContain("send clawtrate:link");
    expect(fromPage(window)).toEqual(valid(1, "Hi"));
    expect(fromPage(window)).toBeNull();
  });

  it("F-248: only the window's current top frame on the page it loaded takes a link; any other caller leaves it", async () => {
    const window = await startWith("win32", ["--", link("Hi")]);
    const top = window.webContents.mainFrame;
    const page = top.url;
    expect(page.startsWith("file:") && page.endsWith("/renderer/index.html"), page).toBe(true);
    const refused: [string, unknown][] = [
      ["other contents", take({ mainFrame: top }, top)],
      ["a frame that navigated or closed", take(window.webContents, null)],
      ["another frame on the page", take(window.webContents, { url: page, detached: false })],
      ["another file beside the page", fromUrl(window, page.replace("index.html", "other.html"))],
      [
        "a file under the page's folder",
        fromUrl(window, page.replace("index.html", "x/index.html")),
      ],
      ["the page with a query", fromUrl(window, `${page}?theme=dark`)],
      ["a web page", fromUrl(window, "https://example.invalid/renderer/index.html")],
      ["no URL", fromUrl(window, "")],
    ];
    top.detached = true;
    refused.push(["a top frame no longer in the window", fromPage(window)]);
    top.detached = false;
    for (const [caller, answer] of refused) expect(answer, caller).toBeNull();
    // None of them took it: the page still does, also once it moved to a fragment of itself.
    expect(fromPage(window)).toEqual(valid(1, "Hi"));
    emit("second-instance", {}, ["C:/app/Clawtrate.exe", "--", link("Again")], "C:/");
    expect(fromUrl(window, `${page}#composer`)).toEqual(valid(2, "Again"));
    expect(fromPage(window)).toBeNull();
  });

  it("F-248: in development the page is the dev server's own, not another one it serves", async () => {
    vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:5199");
    const window = await startWith("win32", ["--", link("Dev")], false);
    const page = window.webContents.mainFrame.url;
    expect(page).toBe("http://localhost:5199/");
    for (const other of [
      "http://localhost:5199/other.html",
      "http://localhost:5199/?motion=reduce",
      "http://localhost:5200/",
      "http://127.0.0.1:5199/",
    ])
      expect(fromUrl(window, other), other).toBeNull();
    expect(fromPage(window)).toEqual(valid(1, "Dev"));
  });

  it("F-248: the page expected is the one the window loads, with the dev server address unset, empty or ignored", async () => {
    const cases: [string, string | undefined, boolean][] = [
      ["development, unset", undefined, false],
      ["development, empty", "", false],
      ["packaged, a dev server named", "http://localhost:5199", true],
    ];
    for (const [name, address, packaged] of cases) {
      recorded.calls.length = 0;
      recorded.windows.length = 0;
      vi.resetModules();
      vi.unstubAllEnvs();
      vi.stubEnv("CLAWTRATE_DATA_DIR", dataDir);
      vi.stubEnv("CLAWTRATE_SCREENSHOT", "");
      vi.stubEnv("ELECTRON_RENDERER_URL", address);
      const window = await startWith("win32", ["--", link("Here")], packaged);
      const page = window.webContents.mainFrame.url;
      expect(page.startsWith("file:") && page.endsWith("/renderer/index.html"), name).toBe(true);
      expect(fromUrl(window, "http://localhost:5199/"), name).toBeNull();
      expect(fromPage(window), name).toEqual(valid(1, "Here"));
    }
  });

  it("F-248: a dev server address that isn't a URL starts the app, and no page takes the link", async () => {
    vi.stubEnv("ELECTRON_RENDERER_URL", "not a url");
    const window = await startWith("win32", ["--", link("Kept")], false);
    expect(window.webContents.mainFrame.url).toBe("about:blank");
    expect(fromPage(window)).toBeNull();
    expect(fromUrl(window, "not a url")).toBeNull();
  });

  it("F-248: the page is loaded from the one file URL it is checked against, never by its path", async () => {
    for (const [name, address, packaged] of [
      ["packaged", undefined, true],
      ["development, the dev server address empty", "", false],
    ] as const) {
      recorded.calls.length = 0;
      recorded.windows.length = 0;
      recorded.loads.length = 0;
      vi.resetModules();
      vi.stubEnv("ELECTRON_RENDERER_URL", address);
      const window = await startWith("win32", ["--", link("Here")], packaged);
      expect(recorded.loads, name).toEqual([`loadURL ${PAGE}`]);
      expect(fromPage(window), name).toEqual(valid(1, "Here"));
    }
  });

  it("F-248: the app's page is the document its top frame committed: an address changed within a document makes none", async () => {
    const window = await startWith("win32", ["--", link("Hi")]);
    // Another document commits in the frame, then gives itself the page's address.
    commit(window, PAGE.replace("index.html", "other.html"));
    moveWithin(window, PAGE);
    expect(fromPage(window), "a document moved to the page's address").toBeNull();
    moveWithin(window, `${PAGE}#composer`);
    expect(fromPage(window)).toBeNull();
    // The page commits again. Moved elsewhere within itself, it takes nothing until it is back.
    commit(window, PAGE);
    moveWithin(window, `${PAGE}?theme=dark`);
    expect(fromPage(window), "the page at another address").toBeNull();
    moveWithin(window, PAGE.replace("index.html", "index.html/x"));
    expect(fromPage(window)).toBeNull();
    // None of those took the link: the page, back at its own address, a fragment aside, does.
    moveWithin(window, `${PAGE}#composer`);
    expect(fromPage(window)).toEqual(valid(1, "Hi"));
  });

  it("F-248: a frame the page left, or an error page in its place, takes nothing, and the link waits", async () => {
    const window = await startWith("win32", ["--", link("Hi")]);
    // The page commits again in a new frame; the frame it left asks, attached or not.
    const old = commit(window, PAGE, { detachOld: false });
    expect(take(window.webContents, old), "the frame the page left").toBeNull();
    old.detached = true;
    expect(take(window.webContents, old)).toBeNull();
    // An error page shown in the page's place commits no document of the app's.
    window.webContents.mainFrame.url = "chrome-error://chromewebdata/";
    expect(fromPage(window), "an error page").toBeNull();
    commit(window, PAGE);
    expect(fromPage(window)).toEqual(valid(1, "Hi"));
  });

  it("F-248: a second launch brings the window forward and hands over its link, the latest only", async () => {
    const window = await startWith("win32", []);
    window.minimized = true;
    recorded.calls.length = 0;
    recorded.runtimeUse.length = 0;
    emit("second-instance", {}, ["C:/app/Clawtrate.exe"], "C:/");
    expect(recorded.calls, "without a link it only comes forward").toEqual([
      "restore",
      "show",
      "focus",
    ]);
    recorded.calls.length = 0;
    emit("second-instance", {}, ["C:/app/Clawtrate.exe", "--", link("First")], "C:/");
    emit("second-instance", {}, ["C:/app/Clawtrate.exe", "--", link("Second")], "C:/");
    // The window is told a link waits, and nothing more.
    expect(recorded.calls).toEqual([
      ...["send clawtrate:link", "restore", "show", "focus"],
      ...["send clawtrate:link", "restore", "show", "focus"],
    ]);
    expect(fromPage(window)).toEqual(valid(2, "Second"));
    expect(fromPage(window)).toBeNull();
    expect(recorded.windows).toHaveLength(1);
    // A link touches nothing of the gateway client, its access or the credentials.
    expect(recorded.runtimeUse).toEqual([]);
  });

  it("F-248: a refused link reaches the window as invalid, and no log or call holds it", async () => {
    const logged = (["debug", "error", "info", "log", "trace", "warn"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    try {
      const window = await startWith("win32", ["--", `${link("Zq7secret")}&send=1`]);
      expect(fromPage(window)).toEqual({ id: 1, status: "invalid" });
      // A link Windows split at a quote, with a piece that looks like a switch.
      const split = ["C:/app/Clawtrate.exe", "--", link("Zq7secret"), "--use-mock-keychain"];
      emit("second-instance", {}, split, "C:/");
      expect(fromPage(window)).toEqual({ id: 2, status: "invalid" });
      emit("open-url", { preventDefault() {} }, "clawtrate://chat?text=Zq7secret");
      expect(fromPage(window)).toEqual({ id: 3, status: "invalid" });
      const said = [...logged.flatMap((spy) => spy.mock.calls), recorded.calls].map((call) =>
        inspect(call),
      );
      for (const words of said) {
        expect(words).not.toContain("Zq7secret");
        expect(words).not.toContain("clawtrate://");
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("F-248: on macOS a link can come before the window, and one with no window open opens one", async () => {
    let ready!: () => void;
    recorded.ready = new Promise<void>((resolve) => (ready = resolve));
    let engineReady!: () => void;
    recorded.engineReady = new Promise<void>((resolve) => (engineReady = resolve));
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    recorded.packaged = true;
    await import("../src/main/index.ts");
    const prevented = vi.fn();
    emit("open-url", { preventDefault: prevented }, link("Early"));
    expect(prevented).toHaveBeenCalledOnce();
    expect(recorded.windows, "no window before the app is ready").toHaveLength(0);
    ready();
    await vi.waitFor(() => expect(recorded.windows).toHaveLength(1));
    const first = recorded.windows[0]!;
    expect(recorded.loads).toHaveLength(1);
    // The page's head is answered at once, whatever the engine does (#6863).
    const head = { sender: first.webContents, senderFrame: first.webContents.mainFrame };
    expect(recorded.handlers.get("clawtrate:copied-theme")!(head)).toBeUndefined();
    expect(head).toHaveProperty("returnValue", null);
    const shown = first.listeners.get("ready-to-show")!();
    const hello = vi.fn();
    const reply = recorded.handlers.get("clawtrate:hello")!({ sender: first.webContents });
    const answered = Promise.resolve(reply).then(hello);
    // So does the second copy of unsent messages (#6853): the page asks for it first of all.
    const copy = recorded.handlers.get("clawtrate:draft-copy")!({
      sender: first.webContents,
      senderFrame: first.webContents.mainFrame,
    });
    emit("second-instance", {}, []);
    await Promise.resolve();
    expect(recorded.windows).toHaveLength(1);
    expect(hello).not.toHaveBeenCalled();
    expect(recorded.calls).not.toContain("show");
    engineReady();
    await Promise.all([shown, answered]);
    await expect(copy).resolves.toBeNull();
    expect(recorded.calls).toContain("show");
    expect(hello).toHaveBeenCalledWith(expect.objectContaining({ state: expect.any(Object) }));
    expect(fromPage(first)).toEqual(valid(1, "Early"));
    // The window closes and the app stays open, as on macOS.
    first.closed = true;
    first.listeners.get("closed")!();
    emit("open-url", { preventDefault: prevented }, link("Later"));
    expect(recorded.windows).toHaveLength(2);
    const second = recorded.windows[1]!;
    expect(fromPage(first), "the closed window").toBeNull();
    expect(fromPage(second)).toEqual(valid(2, "Later"));
  });
});

it.each(["darwin", "win32"] as const)(
  "#6091: on %s the chat the page has on screen reaches the engine's session while somebody is at it",
  async (system) => {
    const { powerMonitor } = await import("electron");
    Object.assign(powerMonitor, {
      getSystemIdleTime: () => 0,
      getSystemIdleState: () => "active",
    });
    onTestFinished(() => {
      Reflect.deleteProperty(powerMonitor, "getSystemIdleTime");
      Reflect.deleteProperty(powerMonitor, "getSystemIdleState");
    });
    const present = vi.fn<(chat: string | null) => void>();
    recorded.session = { apply: async () => undefined, openTasks: () => new Set(), present };
    const window = await startWith(system, []);
    Object.assign(window, { focused: true, visible: true, minimized: false });
    const page = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    const { origin } = (await recorded.handlers.get("clawtrate:hello")!(page)) as {
      origin: string;
    };
    await recorded.handlers.get("clawtrate:command")!(
      page,
      { type: "openSession", key: "plan" },
      origin,
    );
    const onScreen = recorded.handlers.get("clawtrate:chat-on-screen")!;
    const told = () => present.mock.calls.splice(0).map(([chat]) => chat);

    onScreen({ ...page, senderFrame: { ...page.senderFrame } }, "plan");
    expect(told()).toEqual([]);
    onScreen(page, "plan");
    expect(told()).toEqual(["plan"]);
    if (system === "darwin") {
      recorded.posted.get("com.apple.screensaver.didstart")!();
      expect(told()).toEqual([null]);
      recorded.posted.get("com.apple.screensaver.didstop")!();
      expect(told()).toEqual(["plan"]);
    }
    onScreen(page, null);
    expect(told()).toEqual([null]);
  },
);

it("#6091: on Windows somebody is at a chat only in a window that can be seen, on a PC in use", async () => {
  const atChat = await import("../src/main/at-chat.ts");
  const look = vi.fn();
  const follow = vi.spyOn(atChat, "followAtChat").mockReturnValue({ show: vi.fn(), look });
  const { powerMonitor } = await import("electron");
  const state = vi.fn(() => "active" as ReturnType<typeof powerMonitor.getSystemIdleState>);
  powerMonitor.getSystemIdleState = state;
  onTestFinished(() => {
    follow.mockRestore();
    Reflect.deleteProperty(powerMonitor, "getSystemIdleState");
  });
  await startUp("win32", true);
  await vi.waitFor(() => expect(follow).toHaveBeenCalledOnce());
  const { driven, inFront, inUse } = follow.mock.calls[0]![0];
  const win = recorded.windows[0]!;
  Object.assign(win, { focused: true, visible: true, minimized: false });
  expect([inFront(), driven()]).toEqual([true, 0]);
  // Windows still calls it focused, and its page is told nothing.
  win.minimized = true;
  win.listeners.get("minimize")!();
  expect([inFront(), look.mock.calls.length]).toEqual([false, 1]);
  Object.assign(win, { minimized: false, visible: false });
  win.listeners.get("hide")!();
  expect([inFront(), look.mock.calls.length]).toEqual([false, 2]);
  Object.assign(win, { focused: false, visible: true });
  expect(inFront()).toBe(false);
  expect(inUse!()).toBe(true);
  expect(state).toHaveBeenCalledWith(120);
  for (const other of ["idle", "locked", "unknown"] as const) {
    state.mockReturnValue(other);
    expect(inUse!(), other).toBe(false);
  }
});

it("#8771: a start that takes long has one window, which shows the logo until its page has something", async () => {
  const { window: own, first, engineReady } = await pageWaits();
  const content = Promise.withResolvers<unknown>();
  own.webContents.executeJavaScript = () => content.promise;
  const shown = own.listeners.get("ready-to-show")!();
  vi.advanceTimersByTime(2_999);
  expect([own.visible, own.contentView.children.length]).toEqual([false, 0]);
  vi.advanceTimersByTime(1);
  expect([own.visible, own.contentView.children.length]).toEqual([true, 1]);
  vi.advanceTimersByTime(7_000);
  // Its chats are what takes long, as after an update.
  expect(own.accessibleTitle).toContain("Getting your chats ready");
  // Opened again meanwhile, it comes to the front, and no second one opens.
  recorded.calls.length = 0;
  emit("activate");
  expect(recorded.calls).toEqual(["show"]);
  recorded.calls.length = 0;
  engineReady();
  await first;
  for (let turn = 0; turn < 3; turn += 1) await new Promise((next) => setImmediate(next));
  expect(own.contentView.children, "the page is still empty").toHaveLength(1);
  content.resolve(undefined);
  await shown;
  expect([own.visible, own.contentView.children.length, own.accessibleTitle]).toEqual([
    true,
    0,
    "",
  ]);
  expect(recorded.calls, "it isn't brought forward again").not.toContain("show");
  expect(recorded.windows).toEqual([own]);
  expect(recorded.quits).toBe(0);
});

it.each([
  ["darwin", true, "show"],
  ["darwin", false, "showInactive"],
  // On Windows the system decides which app may come to the front.
  ["win32", false, "show"],
] as const)(
  "#8771: on %s, with Clawtrate in front: %s, the logo comes up by %s",
  async (system, active, how) => {
    recorded.active = active;
    const { engineReady, first } = await pageWaits(true, system);
    recorded.calls.length = 0;
    vi.advanceTimersByTime(3_000);
    expect(recorded.calls).toEqual([how]);
    engineReady();
    await first;
  },
);

it.each([
  [1, 0, null],
  [4, 1, null],
  [12, 1, "This Mac is busy. Clawtrate is still opening."],
])(
  "#8771: a page that is there after %i s finds the logo up %i times, and the line %j",
  async (seconds, times, line) => {
    const { window, engineReady, first } = await pageWaits(false);
    engineReady();
    await first;
    await turnsUntil(() => recorded.handlers.has("clawtrate:link:take"));
    recorded.calls.length = 0;
    vi.advanceTimersByTime(seconds * 1_000);
    expect(recorded.calls.filter((call) => /^show/u.test(call))).toHaveLength(times);
    expect(window.contentView.children).toHaveLength(times);
    expect(window.accessibleTitle || null).toBe(line);
    await window.listeners.get("ready-to-show")!();
    // Nothing of it comes later.
    vi.advanceTimersByTime(60_000);
    expect([window.visible, window.contentView.children.length]).toEqual([true, 0]);
    expect(recorded.calls.filter((call) => /^show/u.test(call))).toEqual(["show"]);
    expect(recorded.windows).toEqual([window]);
  },
);

it("#8771: a window closed while the logo stands stays away once its page is there", async () => {
  const { window, engineReady, first } = await pageWaits(false);
  engineReady();
  await first;
  await turnsUntil(() => recorded.handlers.has("clawtrate:link:take"));
  vi.advanceTimersByTime(3_000);
  window.close();
  expect([window.closed, window.visible]).toEqual([false, false]);
  await window.listeners.get("ready-to-show")!();
  vi.advanceTimersByTime(60_000);
  expect([window.visible, window.contentView.children.length]).toEqual([false, 0]);
});

it.each([
  ["darwin", true, ["show"]],
  ["darwin", false, ["showInactive", "bounce informational"]],
  // On Windows the system decides which app may come to the front.
  ["win32", false, ["show"]],
] as const)(
  "#6312: on %s, with Clawtrate in front: %s, its window comes up by %j once it is ready",
  async (system, active, how) => {
    const { window, engineReady, first } = await pageWaits(true, system);
    const shown = window.listeners.get("ready-to-show")!();
    // The person changes the app while it starts.
    recorded.active = active;
    recorded.calls.length = 0;
    engineReady();
    await Promise.all([shown, first]);
    expect(recorded.calls.filter((call) => /^(show|bounce)/u.test(call))).toEqual(how);
    expect(window.visible).toBe(true);
  },
);

it("#5901: the very first start speaks of no chats, however long it takes", async () => {
  const { window, first, engineReady } = await pageWaits(false);
  vi.advanceTimersByTime(60_000);
  expect(recorded.windows).toEqual([window]);
  expect(window.accessibleTitle).toBe("This Mac is busy. Clawtrate is still opening.");
  engineReady();
  await first;
  expect(recorded.windows).toEqual([window]);
});

/** Waits without a turn of the test's own clock, which `vi.waitFor` would move. */
async function turnsUntil(there: () => boolean) {
  while (!there()) await new Promise((resolve) => setImmediate(resolve));
}

/** The app's page asks for its first state, and the engine isn't there until `engineReady`. */
async function pageWaits(before = true, system: NodeJS.Platform = "darwin") {
  recorded.ranBefore = before;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  let engineReady!: () => void;
  recorded.engineReady = new Promise<void>((resolve) => (engineReady = resolve));
  Object.defineProperty(process, "platform", { ...platform, value: system });
  recorded.packaged = true;
  // The app's own pictures are there for any window it opens meanwhile.
  Object.assign(recorded, { appPath: join(import.meta.dirname, "..") });
  await import("../src/main/index.ts");
  while (recorded.windows.length === 0) await new Promise((resolve) => setImmediate(resolve));
  const window = recorded.windows[0]!;
  const sender = window.webContents;
  const send = vi.spyOn(sender, "send");
  const hello = () => recorded.handlers.get("clawtrate:hello")!({ sender });
  /** A change on the engine, and what the page is told of it. */
  const change = (botId: string) => {
    send.mockClear();
    recorded.store!.update((state) => ({ ...state, tasksByBot: { [botId]: [] } }));
    vi.advanceTimersByTime(20);
    return send.mock.calls.filter(([channel]) => channel === "clawtrate:state-patch");
  };
  return { window, hello, first: hello(), engineReady, change };
}

it("#6109: after a start that takes long, the app's window is told of every change", async () => {
  const { first, engineReady, change } = await pageWaits();
  vi.advanceTimersByTime(10_000);
  // The logo came up meanwhile, in the same window.
  expect(recorded.windows).toHaveLength(1);
  engineReady();
  await first;
  expect(change("a")).toEqual([
    ["clawtrate:state-patch", { tasksByBot: { set: { a: [] } } }, expect.any(String)],
  ]);
});

it("#6109: a page replaced while it waited is told nothing until it asks for itself", async () => {
  const { window, hello, first, engineReady, change } = await pageWaits();
  commit(window, PAGE);
  engineReady();
  await first;
  expect(change("a")).toEqual([]);
  await hello();
  expect(change("b")).toEqual([
    ["clawtrate:state-patch", { tasksByBot: { set: { b: [] }, del: ["a"] } }, expect.any(String)],
  ]);
});

/** Clawtrate starts at login, and its engine isn't there until `engineReady`. */
async function startsAtLogin({ before = true, asked = false } = {}) {
  vi.doMock("../src/main/login-item.ts", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    opensWindow: () => false,
  }));
  onTestFinished(() => void vi.doUnmock("../src/main/login-item.ts"));
  recorded.ranBefore = before;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const engine = Promise.withResolvers<void>();
  recorded.engineReady = engine.promise;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  recorded.packaged = true;
  recorded.appPath = join(import.meta.dirname, "..");
  const appReady = Promise.withResolvers<void>();
  if (asked) recorded.ready = appReady.promise;
  await import("../src/main/index.ts");
  if (asked) {
    emit("activate");
    // As long as the Mac takes until the app can make a window.
    vi.setSystemTime(Date.now() + 2_000);
    appReady.resolve();
  }
  await turnsUntil(
    () =>
      recorded.handlers.has("clawtrate:hello") &&
      (asked ? recorded.windows.length > 0 : !recorded.dockVisible),
  );
  /** The start goes on to its end. */
  const engineReady = async () => {
    engine.resolve();
    await turnsUntil(() => recorded.handlers.has("clawtrate:link:take"));
    for (let turn = 0; turn < 5; turn += 1) await new Promise((next) => setImmediate(next));
  };
  return { engineReady, engineFails: engine.reject };
}

it.each([
  ["a first start", false, "This Mac is busy. Clawtrate is still opening."],
  ["a later start", true, "Getting your chats ready"],
])(
  "#8804: %s at login, opened meanwhile, brings the app's one window with the logo and then the line",
  async (_start, before, line) => {
    const { engineReady } = await startsAtLogin({ before });
    vi.advanceTimersByTime(20_000);
    expect(recorded.windows, "nobody opened it").toEqual([]);
    emit("activate");
    const [window] = recorded.windows as [(typeof recorded.windows)[0]];
    expect(recorded.dockVisible).toBe(true);
    vi.advanceTimersByTime(2_999);
    expect([window.visible, window.contentView.children.length]).toEqual([false, 0]);
    vi.advanceTimersByTime(1);
    expect([window.visible, window.contentView.children.length]).toEqual([true, 1]);
    vi.advanceTimersByTime(7_000);
    expect(window.accessibleTitle).toContain(line);
    recorded.calls.length = 0;
    emit("activate");
    emit("second-instance", {}, [], "/");
    expect(recorded.calls, "the same one comes to the front").toEqual(["show", "show"]);
    const hello = recorded.handlers.get("clawtrate:hello")!({ sender: window.webContents });
    await engineReady();
    await hello;
    await window.listeners.get("ready-to-show")!();
    expect([window.visible, window.contentView.children.length]).toEqual([true, 0]);
    expect(recorded.windows).toEqual([window]);
    expect(recorded.quits).toBe(0);
  },
);

it("#8804: opened before the app can make a window, the time already waited counts", async () => {
  const { engineReady } = await startsAtLogin({ asked: true });
  const [window] = recorded.windows as [(typeof recorded.windows)[0]];
  vi.advanceTimersByTime(999);
  expect(window.visible).toBe(false);
  vi.advanceTimersByTime(1);
  expect(window.visible).toBe(true);
  await engineReady();
  expect(recorded.windows).toEqual([window]);
});

it("#8804: the window closed before a start at login is through ends nothing, and opening Clawtrate brings it back", async () => {
  const { engineReady } = await startsAtLogin();
  emit("activate");
  vi.advanceTimersByTime(3_000);
  recorded.windows[0]!.close();
  vi.advanceTimersByTime(20_000);
  expect([recorded.windows.length, recorded.quits]).toEqual([1, 0]);
  emit("activate");
  const again = recorded.windows[1]!;
  vi.advanceTimersByTime(3_000);
  expect([again.visible, again.contentView.children.length]).toEqual([true, 1]);
  await engineReady();
  // The app's own now: a press brings it forward, and its close only puts it away.
  again.close();
  expect([again.closed, again.visible]).toEqual([false, false]);
  emit("activate");
  expect([again.visible, recorded.windows.length, recorded.quits]).toEqual([true, 2, 0]);
});

it("#8804: closed and not opened again, Clawtrate stays in the Dock once it has started, and a press opens it", async () => {
  const { engineReady } = await startsAtLogin();
  emit("activate");
  recorded.windows[0]!.close();
  await engineReady();
  expect([recorded.windows.length, recorded.quits, recorded.dockVisible]).toEqual([1, 0, true]);
  emit("activate");
  expect(recorded.windows).toHaveLength(2);
});

it("#8804: a start at login that nobody opens shows nothing but its menu bar icon", async () => {
  recorded.tasks = { a: [] };
  const { engineReady } = await startsAtLogin();
  vi.advanceTimersByTime(60_000);
  expect([recorded.windows.length, recorded.trayCreated]).toEqual([0, 0]);
  await engineReady();
  expect([recorded.windows.length, recorded.dockVisible, recorded.trayCreated]).toEqual([
    0,
    false,
    1,
  ]);
  expect(recorded.calls.filter((call) => /^(window|show|focus)/u.test(call))).toEqual([]);
});

it("#8804: a link opened while Clawtrate starts at login brings one window, which gets the link at the end of the start", async () => {
  const { engineReady } = await startsAtLogin();
  const event = { preventDefault: vi.fn() };
  emit("open-url", event, link("Water"));
  emit("open-url", event, link("Prune"));
  emit("activate");
  expect(recorded.windows).toHaveLength(1);
  const [window] = recorded.windows as [(typeof recorded.windows)[0]];
  await engineReady();
  expect(recorded.windows).toEqual([window]);
  expect(fromPage(window)).toMatchObject({ status: "valid", link: { text: "Prune" } });
});

it.each([
  ["another program has its port", "port"],
  ["the disk is full", "no-space"],
  ["the engine doesn't start", "other"],
] as const)(
  "#8804: when %s, a start at login the person opened asks once, with no empty window behind it",
  async (_why, kind) => {
    const { engineFails } = await startsAtLogin();
    const { EngineHeldError, EnginePortTakenError } = await import("../src/engine/process.ts");
    emit("activate");
    vi.advanceTimersByTime(3_000);
    const [window] = recorded.windows as [(typeof recorded.windows)[0]];
    expect(window.visible).toBe(true);
    const seen: boolean[] = [];
    // Quit, in each of the three.
    recorded.ask.mockImplementation(() => {
      vi.advanceTimersByTime(60_000);
      seen.push(window.visible);
      return 1;
    });
    engineFails(
      kind === "port"
        ? new EnginePortTakenError(18_790)
        : kind === "no-space"
          ? new EngineHeldError("no-space")
          : new Error("stand-in"),
    );
    await turnsUntil(() => recorded.calls.includes("exit 1"));
    expect(seen).toEqual([false]);
    expect(recorded.windows).toEqual([window]);
  },
);

it("#8804: opened only while a failed start at login asks, the window waits for Try again", async () => {
  const { engineFails } = await startsAtLogin();
  const { EnginePortTakenError } = await import("../src/engine/process.ts");
  const again = Promise.withResolvers<void>();
  recorded.ask.mockImplementationOnce(() => {
    emit("activate");
    vi.advanceTimersByTime(60_000);
    expect(recorded.windows.map(({ visible }) => visible)).toEqual([false]);
    recorded.engineReady = again.promise;
    return 0;
  });
  engineFails(new EnginePortTakenError(18_790));
  await turnsUntil(() => recorded.ask.mock.calls.length === 1);
  for (let turn = 0; turn < 5; turn += 1) await new Promise((next) => setImmediate(next));
  vi.advanceTimersByTime(3_000);
  expect(recorded.windows.map(({ visible }) => visible)).toEqual([true]);
  again.resolve();
  await turnsUntil(() => recorded.handlers.has("clawtrate:link:take"));
  expect(recorded.ask).toHaveBeenCalledOnce();
});

/** A quit as Electron begins one, and whether the app held it. */
function quit(): boolean {
  let held = false;
  emit("before-quit", {
    preventDefault: () => {
      held = true;
    },
  });
  return held;
}

/** The Mac app's own program, as a second launch names it. */
const MAC_APP = "/Applications/Clawtrate.app/Contents/MacOS/Clawtrate";

describe("Mac computer use at launch", () => {
  /** The real launch sequence with an in-memory peer, fake hosts and the recorder's own data. */
  async function launch(
    options: {
      hidden?: boolean;
      /** `local`: the app's own way to the Mac, with nothing of it replaced. */
      enabled?: boolean | "local";
      missing?: boolean;
      invite?: boolean;
    } = {},
  ) {
    const { hidden = true, enabled = true, missing = false, invite = true } = options;
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    recorded.packaged = true;
    const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: enabled === "local" ? join(dataDir, "Resources") : dataDir,
    });
    const [peer, socket] = duplexPair();
    const sent: string[] = [];
    peer.on("data", (bytes: Buffer) => sent.push(bytes.toString()));
    const ready = Promise.withResolvers<void>();
    recorded.ready = ready.promise;
    const close = vi.fn();
    const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status: "confirmed" }));
    const unwatch = vi.fn();
    const watching = Promise.withResolvers<() => void>();
    const names = ["rOld000"];
    if (hidden && invite) names.push("r123456");
    const claim = vi.fn(async () => socket);
    const mode = await import("../src/main/computer-mode.ts");
    const mac = await import("@clawtrate/engine/mac");
    const launch = await import("../src/main/computer-launch.ts");
    // Keep the test sandbox and its scripted engine. Only the host and the offer are stand-ins.
    if (enabled)
      vi.spyOn(mode, "computerMode").mockReturnValue(enabled === "local" ? enabled : "installed");
    const local = vi.spyOn(mac, "appComputer");
    if (enabled !== "local") local.mockReturnValue({ perform, close: vi.fn() });
    const remote = vi.spyOn(mac, "installedComputer").mockReturnValue({ perform, close });
    const offers = vi.spyOn(launch, "installedOffers").mockReturnValue(
      missing
        ? null
        : {
            names: () => names,
            watch: (changed) => {
              watching.resolve(changed);
              return unwatch;
            },
            claim,
          },
    );
    const updates = vi.spyOn(
      await import("../src/main/update/build-info.ts"),
      "startDesktopUpdates",
    );
    onTestFinished(() => {
      ready.resolve();
      socket.destroy();
      peer.destroy();
      vi.restoreAllMocks();
      if (resources) Object.defineProperty(process, "resourcesPath", resources);
      else Reflect.deleteProperty(process, "resourcesPath");
    });
    const args = process.argv;
    try {
      process.argv = hidden ? [MAC_APP, "--computer-link=r123456"] : [MAC_APP];
      await import("../src/main/index.ts");
    } finally {
      process.argv = args;
    }
    const send = (request: unknown) => peer.write(JSON.stringify(request) + "\n");
    return {
      ready: ready.resolve,
      socket,
      claim,
      unwatch,
      close,
      perform,
      local,
      remote,
      offers,
      updates,
      async connect() {
        ready.resolve();
        const changed = await watching.promise;
        if (!hidden) {
          expect(claim).not.toHaveBeenCalled();
          names.push("r123456");
          changed();
        }
        await vi.waitFor(() => expect(sent.join("")).toBe('{"version":1}\n'));
        expect(claim.mock.calls).toEqual([["r123456"]]);
        send({ op: "show", actor: { kind: "bot", name: "Otto" } });
        await vi.waitFor(() =>
          expect(recorded.tray?.map((item) => item.label)).toContain("Stop computer use"),
        );
      },
      send,
    };
  }

  it("#3348: an ordinary build cannot start a Mac host from a launch argument", async () => {
    const { computerMode } = await import("../src/main/computer-mode.ts");
    expect(computerMode("darwin", true, "production")).toBe("local");
    expect(computerMode("darwin", false, "production")).toBeNull();
    expect(computerMode("linux", true, "production")).toBeNull();
    for (const mode of ["sandbox", "refused", "windows"] as const)
      expect(computerMode("darwin", true, mode)).toBeNull();
    const host = await launch({ enabled: false });
    host.ready();
    expect(recorded.quits).toBe(1);
    expect(recorded.lock).not.toHaveBeenCalled();
    expect(host.offers).not.toHaveBeenCalled();
    expect(recorded.windows).toHaveLength(0);
  });

  it("#3348: the app's own bots leave a password prompt to the person, on the way the app builds it", async () => {
    // Beside the app's resources, as in a packaged app. Both programs are stand-ins.
    const helpers = join(dataDir, "Helpers");
    const at = (name: string) => JSON.stringify(join(helpers, name));
    mkdirSync(helpers);
    const program = (name: string, source: string) =>
      writeFileSync(
        join(helpers, name),
        `#!${process.execPath}\nconst fs = require("node:fs");\n${source}`,
        { mode: 0o700 },
      );
    program(
      "ClawtrateConsole",
      `if (process.argv.length === 2) console.log("ready");
      else process.stdin.on("data", (data) => {
        const asked = String(data);
        const typed = ${at("typed")};
        const keys = fs.existsSync(typed) ? [...fs.readFileSync(typed, "utf8")].length : 0;
        const use = keys + " 0 0 0 0 0 60.000 0";
        if (asked === "i" && fs.existsSync(${at("screen")}))
          return process.stdout.write(require("node:child_process").execFileSync(${at("asks")}, [fs.readFileSync(${at("screen")}, "utf8")]));
        if (asked === "i") return console.log(fs.existsSync(${at("prompt")}) ? "dialog" : "clear");
        if (asked === "u") return console.log(use);
        console.log(asked[0] === "w" ? "501 1 1 0;1 0 0 9999 9999 1||" + use : "clear");
      });`,
    );
    program(
      "cua-driver",
      `if (process.argv[2] === "serve") {
        process.umask(0o177);
        const server = require("node:net").createServer((peer) => peer.end());
        server.listen(process.argv[process.argv.indexOf("--socket") + 1]);
        process.stdin.resume().once("end", () => server.close());
      } else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        let result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } };
        if (method === "tools/call") {
          if (params.name === "type_text") fs.appendFileSync(${at("typed")}, params.arguments.text);
          result = {
            content: [{ type: "image", mimeType: "image/png", data: "cG5n" }],
            structuredContent: { screenshot_width: 16, screenshot_height: 9, screen_width: 16, screen_height: 9, scale_factor: 1, effect: "unverifiable" },
          };
        }
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });`,
    );
    // The helper's own check, on made-up screens: it needs macOS to build.
    const checks = process.platform === "darwin";
    if (checks)
      execFileSync("/usr/bin/xcrun", [
        "clang",
        "-fobjc-arc",
        "-Wno-unused-function",
        "-mmacosx-version-min=12.0",
        ...["AppKit", "ApplicationServices", "ScreenCaptureKit", "IOKit"].flatMap((each) => [
          "-framework",
          each,
        ]),
        join(import.meta.dirname, "mac/person-dialog.m"),
        "-o",
        join(helpers, "asks"),
      ]);
    recorded.trusted = true;
    onTestFinished(() => void (recorded.trusted = false));
    const app = await launch({ hidden: false, enabled: "local" });
    app.ready();
    await vi.waitFor(() => expect(app.local).toHaveBeenCalled());
    const bots = app.local.mock.results[0]!.value as ComputerHost;
    const signal = new AbortController().signal;
    const looks = async () =>
      expect(await bots.perform({ action: "screenshot" }, signal)).toMatchObject({
        status: "picture",
      });
    const types = () => bots.perform({ action: "type", text: "hello" }, signal);
    await looks();
    expect(await types()).toEqual({ status: "sent" });
    writeFileSync(join(helpers, "prompt"), "");
    expect(await types()).toEqual({ status: "dialog" });
    await looks();
    expect(await types()).toEqual({ status: "dialog" });
    rmSync(join(helpers, "prompt"));
    await looks();
    expect(await types()).toEqual({ status: "sent" });
    if (checks) {
      // System Settings asks for the password in a window of its own (Users & Groups > Add User), and
      // another program of macOS whether an app may control the Mac.
      for (const screen of ["add-user", "accessibility"]) {
        writeFileSync(join(helpers, "screen"), screen);
        expect(await types()).toEqual({ status: "dialog" });
        await looks();
        expect(await types()).toEqual({ status: "dialog" });
      }
      // Nor does the list under its search field.
      writeFileSync(join(helpers, "screen"), "suggestions");
      await looks();
      expect(await types()).toEqual({ status: "sent" });
      // It says nothing in time while it loads a page.
      writeFileSync(join(helpers, "screen"), "loading");
      expect(await types()).toEqual({ status: "slow" });
      // An ordinary page of it stops nothing.
      writeFileSync(join(helpers, "screen"), "page");
      await looks();
      expect(await types()).toEqual({ status: "sent" });
    }
    expect(readFileSync(join(helpers, "typed"), "utf8")).toBe(
      checks ? "hellohellohellohello" : "hellohello",
    );
    bots.close();
    quit();
    // It builds the helper's check, and System Settings stays silent for two seconds.
  }, 60_000);

  it("#3348: an ordinary app opens without loading the private Mac module", async () => {
    const host = await launch({ hidden: false, enabled: false });
    host.ready();
    await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
    expect(recorded.windows).toHaveLength(1);
    expect(recorded.calls).not.toContain("policy accessory");
    expect(host.offers).not.toHaveBeenCalled();
    expect(host.remote).not.toHaveBeenCalled();
    quit();
  });

  it("#3348: quitting before Mac readiness prevents both a host and a later window", async () => {
    const host = await launch();
    quit();
    host.ready();
    askForWindow();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(host.offers).not.toHaveBeenCalled();
    expect(host.local).not.toHaveBeenCalled();
    expect(host.updates).not.toHaveBeenCalled();
    expect(recorded.windows).toHaveLength(0);
  });

  it("#3348: the second Mac process hands off only its intent and never opens a host", async () => {
    recorded.lock.mockReturnValue(false);
    const host = await launch();
    host.ready();
    expect(recorded.lock).toHaveBeenCalledWith({ computerLink: true });
    expect(host.offers).not.toHaveBeenCalled();
    expect(recorded.quits).toBe(1);
    expect(recorded.windows).toHaveLength(0);
  });

  it("#3348: a failed background handshake exits without starting an engine or a window", async () => {
    const host = await launch({ missing: true });
    host.ready();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(host.remote).not.toHaveBeenCalled();
    expect(host.local).not.toHaveBeenCalled();
    expect(host.updates).not.toHaveBeenCalled();
    expect(recorded.windows).toHaveLength(0);
  });

  it("#3348: the hidden Mac serves one peer with a local Stop and no ordinary startup", async () => {
    const host = await launch();
    expect(recorded.dockVisible).toBe(false);
    expect(host.offers).not.toHaveBeenCalled();
    await host.connect();
    expect(host.offers).toHaveBeenCalledOnce();
    expect(host.remote).toHaveBeenCalledOnce();
    expect(host.perform).not.toHaveBeenCalled();
    expect(host.local).not.toHaveBeenCalled();
    expect(host.updates).not.toHaveBeenCalled();
    expect(recorded.menu).toEqual([]);
    expect(recorded.tray?.[0]?.label).toBe("Otto is using this Mac");
    expect(recorded.windows).toHaveLength(0);
    expect(recorded.handlers.size).toBe(0);
    expect(recorded.runtimeUse).toEqual([]);
    emit("second-instance", {}, [MAC_APP, "--other"], "/", { computerLink: true });
    expect(recorded.dockVisible).toBe(false);
    host.send({ op: "bot", id: 1, action: { action: "screenshot" } });
    await vi.waitFor(() => expect(host.perform).toHaveBeenCalledOnce());
    host.socket.pause();
    host.send({ op: "bot", id: 2, action: { action: "type", text: "late" } });
    const stop = recorded.tray!.find((item) => item.label === "Stop computer use")!;
    (stop.click as () => void)();
    expect(host.close).toHaveBeenCalledOnce();
    expect(host.socket.destroyed).toBe(true);
    expect(host.unwatch).toHaveBeenCalledOnce();
    expect(recorded.quits).toBe(1);
    expect(recorded.tray).toBeNull();
    host.socket.resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(host.perform).toHaveBeenCalledOnce();
    expect(recorded.windows).toHaveLength(0);
  });

  it("#3348: the service bot reuses an open Mac app alongside its own engine with Stop in reach", async () => {
    const host = await launch({ hidden: false });
    host.ready();
    await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
    const win = recorded.windows[0]!;
    await win.listeners.get("ready-to-show")!();
    const embedded = recorded.computer!;
    expect(host.local).toHaveBeenCalledOnce();
    // The last thing startup tells the page, once it has read the notifications' file.
    await vi.waitFor(() =>
      expect(recorded.calls).toContain("send clawtrate:notifications:changed with data"),
    );
    recorded.calls.length = 0;
    await host.connect();
    expect(recorded.windows).toEqual([win]);
    expect(recorded.computer).toBe(embedded);
    expect(recorded.calls).toEqual([]);
    expect(host.local).toHaveBeenCalledOnce();
    expect(host.remote).toHaveBeenCalledOnce();
    expect(recorded.tray?.[0]?.label).toBe("Otto is using this Mac");
    host.send({ op: "bot", id: 1, action: { action: "screenshot" } });
    await vi.waitFor(() => expect(host.perform).toHaveBeenCalledOnce());
    const stop = vi.fn();
    embedded.activity!({ kind: "bot", name: "Pip", stop });
    expect(stop).toHaveBeenCalledOnce();
    (recorded.tray!.find((item) => item.label === "Stop computer use")!.click as () => void)();
    await vi.waitFor(() => expect(host.socket.destroyed).toBe(true));
    expect(host.close).toHaveBeenCalledOnce();
    expect(recorded.quits).toBe(0);
    expect(recorded.windows).toEqual([win]);
    expect(recorded.computer).toBe(embedded);
    const next = vi.fn();
    embedded.activity!({ kind: "bot", name: "Pip", stop: next });
    expect(next).not.toHaveBeenCalled();
    embedded.activity!(null);
    quit();
  });

  it("#5276: who is at a chat hears it as a bot or a paired device takes the Mac and gives it back", async () => {
    const atChat = await import("../src/main/at-chat.ts");
    const looks = vi.fn();
    const follow = vi.spyOn(atChat, "followAtChat").mockReturnValue({ show: vi.fn(), look: looks });
    const host = await launch({ hidden: false });
    host.ready();
    await vi.waitFor(() => expect(follow).toHaveBeenCalledOnce());
    const { driven } = follow.mock.calls[0]![0];
    expect(driven()).toBe(0);
    // Its own engine's bot, then a device that only watches, then nobody.
    recorded.computer!.activity!({ kind: "bot", name: "Pip", stop: vi.fn() });
    expect([driven(), looks.mock.calls.length]).toEqual([Infinity, 1]);
    recorded.computer!.activity!({ kind: "watching", name: "Phone", stop: vi.fn() });
    expect(driven()).toBe(Infinity);
    const before = Date.now();
    recorded.computer!.activity!(null);
    const gaveBack = driven();
    expect(gaveBack).toBeGreaterThanOrEqual(before);
    expect(gaveBack).toBeLessThanOrEqual(Date.now());
    // A background engine's bot has it through the installed app.
    await host.connect();
    expect(driven()).toBe(Infinity);
    quit();
  });

  it("#3348: a background request leaves a running Mac window minimized with Stop available", async () => {
    const host = await launch({ hidden: false });
    await host.connect();
    await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
    const win = recorded.windows[0]!;
    await win.listeners.get("ready-to-show")!();
    expect(recorded.tray?.some((line) => line.label === "Stop computer use")).toBe(true);
    win.minimized = true;
    win.listeners.get("minimize")!();
    recorded.calls.length = 0;
    emit("second-instance", {}, [MAC_APP, "--other"], "/", { computerLink: true });
    expect(recorded.tray?.[0]?.label).toBe("Otto is using this Mac");
    expect(recorded.calls).toEqual([]);
    emit("second-instance", {}, [MAC_APP], "/", {});
    expect(recorded.calls).toContain("restore");
    expect(recorded.windows).toHaveLength(1);
    expect(host.offers).toHaveBeenCalledOnce();
    expect(host.remote).toHaveBeenCalledOnce();
    quit();
  });

  it.each(["activate", "open-file", "open-url", "second-instance"])(
    "#3348: %s opens the same Mac app once while a background session continues",
    async (event) => {
      const host = await launch();
      await host.connect();
      if (event === "open-url") emit(event, { preventDefault() {} }, link("Day"));
      else if (event === "second-instance") emit(event, {}, [MAC_APP], "/", {});
      else emit(event, {}, false);
      emit("activate", {}, false);
      await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
      expect(recorded.dockVisible).toBe(true);
      expect(recorded.windows).toHaveLength(1);
      expect(recorded.calls.filter((call) => call === "policy regular")).toHaveLength(1);
      expect(host.local).toHaveBeenCalledOnce();
      expect(host.remote).toHaveBeenCalledOnce();
      expect(host.updates).toHaveBeenCalledOnce();
      expect(host.socket.destroyed).toBe(false);
      if (event === "open-url") expect(fromPage(recorded.windows[0]!)).toEqual(valid(1, "Day"));
      const stop = vi.fn();
      recorded.computer!.activity!({ kind: "bot", name: "Pip", stop });
      expect(stop).toHaveBeenCalledOnce();
      host.socket.destroy();
      await vi.waitFor(() => expect(host.close).toHaveBeenCalledOnce());
      expect(recorded.quits).toBe(0);
      quit();
    },
  );

  it("#3348: a normal opening before Mac readiness keeps one interface and one inbox", async () => {
    const host = await launch();
    emit("second-instance", {}, [MAC_APP], "/", {});
    expect(recorded.windows).toHaveLength(0);
    await host.connect();
    await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
    expect(recorded.windows).toHaveLength(1);
    expect(host.offers).toHaveBeenCalledOnce();
    expect(host.updates).toHaveBeenCalledOnce();
    expect(recorded.quits).toBe(0);
    quit();
  });

  it.each(["before", "after"])(
    "#3348: opening %s the inbox starts keeps a local bot past the idle launch deadline",
    async (order) => {
      const host = await launch({ invite: false });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        if (order === "after") {
          host.ready();
          await vi.waitFor(() => expect(host.offers).toHaveBeenCalledOnce());
        } else expect(host.offers).not.toHaveBeenCalled();
        expect(recorded.computer).toBeUndefined();
        expect(recorded.windows).toHaveLength(0);
        emit("second-instance", {}, [MAC_APP], "/", {});
        if (order === "before") host.ready();
        await vi.waitFor(() => expect(recorded.handlers.has("clawtrate:link:take")).toBe(true));
        expect(host.local).toHaveBeenCalledOnce();
        const stop = vi.fn();
        recorded.computer!.activity!({ kind: "bot", name: "Pip", stop });
        await vi.advanceTimersByTimeAsync(8_100);
        expect(recorded.windows).toHaveLength(1);
        expect(host.claim).not.toHaveBeenCalled();
        expect(host.remote).not.toHaveBeenCalled();
        expect(host.unwatch).not.toHaveBeenCalled();
        expect(recorded.quits).toBe(0);
        expect(stop).not.toHaveBeenCalled();
        quit();
        expect(stop).toHaveBeenCalledOnce();
        expect(host.unwatch).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("#3348: an unused invitation exits after eight seconds with no engine or window", async () => {
    const host = await launch({ invite: false });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      host.ready();
      await Promise.resolve();
      expect(host.offers).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(7_999);
      expect(recorded.quits).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(recorded.quits).toBe(1);
      expect(host.unwatch).toHaveBeenCalledOnce();
      expect(host.claim).not.toHaveBeenCalled();
      expect(host.local).not.toHaveBeenCalled();
      expect(recorded.windows).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["lock-screen", "suspend", "shutdown", "before-quit-for-update", "before-quit"])(
    "#3348: %s closes the Mac host and discards late work before the app exits",
    async (event) => {
      const host = await launch();
      await host.connect();
      host.socket.pause();
      host.send({ op: "bot", id: 1, action: { action: "type", text: "late" } });
      if (event === "before-quit") quit();
      else emit(event);
      expect(host.socket.destroyed).toBe(true);
      expect(host.close).toHaveBeenCalledOnce();
      expect(host.unwatch).toHaveBeenCalledOnce();
      expect(recorded.tray).toBeNull();
      emit("unlock-screen");
      emit("resume");
      host.socket.resume();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(host.perform).not.toHaveBeenCalled();
      expect(host.claim).toHaveBeenCalledOnce();
    },
  );
});

/** Each way the system asks for the window: a link, a second launch with and without one, the Dock. */
function askForWindow(): void {
  emit("open-url", { preventDefault() {} }, link("Late"));
  emit("second-instance", {}, [MAC_APP], "/");
  emit("second-instance", {}, [MAC_APP, "--", link("Later")], "/");
  emit("activate", {}, false);
}

/** The window closes for good, kept by nothing, and the app stays open, as on macOS. */
function close(window: FakeWindow): void {
  window.listeners.get("close")?.({ preventDefault() {} });
  window.closed = true;
  window.listeners.get("closed")!();
}

describe("a Mac session in the menu bar", () => {
  // Attach the staged host to the very item the main process owns. No driver or desktop.
  async function session() {
    const { windowlessComputer } = await import("@clawtrate/engine/mac");
    const make = vi.spyOn(await import("../src/main/menu-bar-item.ts"), "createMenuBarItem");
    const machines = vi.spyOn(await import("../src/host/machines.ts"), "withMachines");
    const window = await startWith("darwin", []);
    const item = make.mock.results[0]!.value;
    const viewer = (await machines.mock.results[0]!.value).client.store as Store<ClawtrateState>;
    machines.mockRestore();
    make.mockRestore();
    const perform = vi.fn(async () => ({ status: "confirmed" as const }));
    const end = vi.fn();
    const host = windowlessComputer(() => ({ perform, close: end }), item.activity);
    await window.listeners.get("ready-to-show")!();
    return { window, host, perform, end, viewer };
  }

  const labels = () => recorded.tray?.map((line) => line.label ?? "—");
  const click = (label: string) =>
    recorded.tray!.find((line) => line.label === label)!.click as () => void;
  async function switchAway(viewer: Store<ClawtrateState>) {
    // Only the window changes machines. The local engine still has its own running bots.
    viewer.update((state) => ({
      ...state,
      bots: [],
      tasksByBot: {},
      connection: {
        ...state.connection,
        otherComputer: { current: true, name: "Office", host: "office.test", here: "this Mac" },
      },
    }));
    expect(recorded.tray).not.toBeNull();
  }

  it("#3348: before any window exists a session alone owns the item until the Mac stops it", async () => {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    const { createMenuBarItem } = await import("../src/main/menu-bar-item.ts");
    const { windowlessComputer } = await import("@clawtrate/engine/mac");
    const ended = vi.fn();
    const item = createMenuBarItem("icon.png", () => false, ended);
    let systemStop!: () => void;
    const perform = vi.fn(async () => ({ status: "ready" as const }));
    const host = windowlessComputer((stop) => {
      systemStop = stop;
      return { perform, close: vi.fn() };
    }, item.activity);
    expect(recorded.trayCreated).toBe(0);
    const stop = vi.fn();
    host.activity!({ kind: "bot", name: "Otto", stop });
    expect(labels()).toEqual(["Otto is using this Mac", "Stop computer use"]);
    expect(recorded.windows).toHaveLength(0);
    expect(perform).not.toHaveBeenCalled();
    systemStop();
    expect(recorded.tray).toBeNull();
    expect(stop).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(ended).toHaveBeenCalledOnce();
  });

  it("#3348: a bot keeps Stop on one menu as the Mac window closes and reopens", async () => {
    recorded.tasks = { a: [{ key: "one", botId: "a", status: "running" } as Task] };
    const { window, host, perform, end } = await session();
    const usual = labels()!;
    expect(usual[0]).toBe("1 bot working on this Mac");
    const stop = vi.fn();
    const actor = { kind: "bot", name: "Otto", stop } as const;
    const working = ["Otto is using this Mac", "Stop computer use", "—", ...usual];
    host.activity!(actor);
    expect(labels()).toEqual(working);
    window.minimized = true;
    window.listeners.get("minimize")!();
    expect(labels()).toEqual(working);
    expect(recorded.trayCount).toBe("1");
    const updates = recorded.trayUpdates;
    host.activity!(actor);
    expect(recorded.trayUpdates).toBe(updates);
    window.minimized = false;
    window.listeners.get("restore")!();
    expect(labels()).toEqual(working);
    close(window);
    emit("window-all-closed");
    expect(labels()![0]).toBe("Otto is using this Mac");
    click("Open Clawtrate")();
    const next = recorded.windows[1]!;
    expect(labels()![1]).toBe("Stop computer use");
    await next.listeners.get("ready-to-show")!();
    expect(labels()).toEqual(working);
    next.visible = false;
    next.listeners.get("hide")!();
    host.activity!({ kind: "watching", name: undefined, stop });
    expect(labels()![0]).toBe("A paired device is watching this Mac");
    host.activity!({ kind: "controlling", name: "Desk", stop });
    expect(labels()![0]).toBe("Desk is controlling this Mac");
    click("Stop computer use")();
    expect(end).toHaveBeenCalledBefore(stop);
    expect(stop).toHaveBeenCalledOnce();
    expect(labels()).toEqual(usual);
    expect(recorded.trayCreated).toBe(1);
    expect(recorded.quits).toBe(0);
    expect(perform).not.toHaveBeenCalled();
  });

  /** The engine's row of Otto's task, on the app's own connection to it. */
  async function ottoHas(mac: Partial<Task>) {
    recorded.store!.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "connected", scopes: ["owner"] },
      tasksByBot: { a: [{ key: "one", botId: "a", status: "running", ...mac } as Task] },
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const top = () => labels()!.slice(0, 3);
  const USING = ["Otto is using this Mac", "Take control", "Stop computer use"];
  const PAUSED = ["Otto is paused on this Mac", "Watching", "Stop computer use"];

  it("#6835: with another app in front, Take control and Watching are one call each, and the menu says only what the engine answered", async () => {
    recorded.tasks = { a: [] };
    recorded.engineCall.mockReset().mockResolvedValue(true);
    const { window, host } = await session();
    const stop = vi.fn();
    await ottoHas({ usesMac: true });
    // No bot is at this Mac yet, as far as the Mac's own host knows.
    expect(labels()).not.toContain("Take control");
    host.activity!({ kind: "bot", name: "Otto", stop });
    expect(top()).toEqual(USING);
    window.minimized = true;
    window.listeners.get("minimize")!();
    click("Take control")();
    expect(recorded.engineCall.mock.calls).toEqual([["computer.control", { take: true }]]);
    expect(top()).toEqual(USING);
    await ottoHas({ usesMac: true, macPaused: true });
    expect(top()).toEqual(PAUSED);
    click("Watching")();
    expect(recorded.engineCall.mock.calls.slice(1)).toEqual([
      ["computer.control", { take: false }],
    ]);
    await ottoHas({ usesMac: true });
    expect(top()).toEqual(USING);
    host.activity!(null);
    await ottoHas({});
    expect(labels()).not.toContain("Take control");
    expect(stop).not.toHaveBeenCalled();
  });

  it("#6835: Take control in a menu that was open as the bot's use of the Mac ended does nothing", async () => {
    recorded.tasks = { a: [] };
    recorded.engineCall.mockReset().mockResolvedValue(true);
    const { host } = await session();
    await ottoHas({ usesMac: true });
    host.activity!({ kind: "bot", name: "Otto", stop: vi.fn() });
    await menu("menu-will-show");
    const press = click("Take control");
    host.activity!(null);
    press();
    expect(recorded.engineCall).not.toHaveBeenCalled();
    await menu("menu-will-close");
    expect(labels()).not.toContain("Take control");
  });

  /** The person opens the item's menu, or it closes, as macOS tells it. */
  const menu = (event: "menu-will-show" | "menu-will-close") => {
    (recorded.tray as unknown as { emit(name: string): void }).emit(event);
    return new Promise<void>((resolve) => setImmediate(resolve));
  };

  it("#4626: the menu a person has open stays as it is while a bot's wait begins and ends, and is right once closed", async () => {
    const { host } = await session();
    const stop = vi.fn();
    const actor = { kind: "bot", name: "Otto", stop } as const;
    host.activity!(actor);
    const open = recorded.tray;
    const updates = recorded.trayUpdates;
    await menu("menu-will-show");
    host.activity!({ ...actor, waiting: true });
    host.activity!(actor);
    host.activity!({ ...actor, waiting: true });
    recorded.store!.update((state) => ({
      ...state,
      tasksByBot: { a: [{ key: "now", botId: "a", status: "running" } as Task] },
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recorded.tray).toBe(open);
    expect(recorded.trayUpdates).toBe(updates);
    await menu("menu-will-close");
    expect(recorded.trayUpdates).toBe(updates + 1);
    expect(labels()!.slice(0, 4)).toEqual([
      "Waiting while you use the Mac",
      "Stop computer use",
      "—",
      "1 bot working on this Mac",
    ]);
    expect(recorded.trayCount).toBe("1");
    // With the menu closed each change shows at once, as before.
    host.activity!(actor);
    expect(labels()![0]).toBe("Otto is using this Mac");
    // Nothing changed while it was open, so nothing is built again.
    const last = recorded.trayUpdates;
    await menu("menu-will-show");
    await menu("menu-will-close");
    expect(recorded.trayUpdates).toBe(last);
    expect(stop).not.toHaveBeenCalled();
  });

  it("#4626: Stop in a menu that was open as the wait began stops the bot, though macOS closes the menu first", async () => {
    const { host, end } = await session();
    const stop = vi.fn();
    const actor = { kind: "bot", name: "Otto", stop } as const;
    host.activity!(actor);
    await menu("menu-will-show");
    const press = click("Stop computer use");
    host.activity!({ ...actor, waiting: true });
    void menu("menu-will-close");
    press();
    expect(end).toHaveBeenCalledBefore(stop);
    expect(stop).toHaveBeenCalledOnce();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(labels()).not.toContain("Stop computer use");
  });

  it("#4626: a session that ends while the menu is open ends at once, and Stop there is never for nothing", async () => {
    const { host, end, perform } = await session();
    const usual = labels()!;
    const stop = vi.fn();
    host.activity!({ kind: "bot", name: "Otto", stop });
    await menu("menu-will-show");
    host.activity!(null);
    expect(end).toHaveBeenCalledOnce();
    expect(await host.perform({ action: "screenshot" }, new AbortController().signal)).toEqual({
      status: "failed",
    });
    expect(perform).not.toHaveBeenCalled();
    // Another bot began while the person was on their way to Stop.
    const next = vi.fn();
    host.activity!({ kind: "bot", name: "Pip", stop: next });
    click("Stop computer use")();
    expect(next).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    await menu("menu-will-close");
    expect(labels()).toEqual(usual);
  });

  it("#4626: with no menu but the session's, its end takes the item away though its menu is open", async () => {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    const { createMenuBarItem } = await import("../src/main/menu-bar-item.ts");
    const ended = vi.fn();
    const item = createMenuBarItem("icon.png", () => false, ended);
    item.activity({ kind: "bot", name: "Otto", stop: vi.fn() });
    await menu("menu-will-show");
    item.activity(null);
    expect(recorded.tray).toBeNull();
    await Promise.resolve();
    expect(ended).toHaveBeenCalledOnce();
    // The next session's item is not taken for the open one.
    item.activity({ kind: "bot", name: "Pip", stop: vi.fn() });
    item.activity({ kind: "bot", name: "Pip", stop: vi.fn(), waiting: true });
    expect(labels()![0]).toBe("Waiting while you use the Mac");
  });

  it("#3348: Stop ends a local bot while the window shows another machine", async () => {
    const { window, host, end, viewer } = await session();
    const stop = vi.fn();
    host.activity!({ kind: "bot", name: "Otto", stop });
    await switchAway(viewer);
    expect(window.visible).toBe(true);
    expect(labels()?.slice(0, 2)).toEqual(["Otto is using this Mac", "Stop computer use"]);
    click("Stop computer use")();
    expect(end).toHaveBeenCalledBefore(stop);
    expect(stop).toHaveBeenCalledOnce();
    expect(labels()).not.toContain("Stop computer use");
    expect(recorded.trayCreated).toBe(1);
    expect(recorded.quits).toBe(0);
  });

  it("#3721: the Mac menu stays on a remote chat and drops a previous session's click", async () => {
    const { window, host, viewer } = await session();
    await switchAway(viewer);
    const actor = { kind: "watching", name: "Desk", stop: vi.fn() } as const;
    host.activity!(actor);
    close(window);
    emit("window-all-closed");
    expect(labels()?.slice(0, 2)).toEqual(["Desk is watching this Mac", "Stop computer use"]);
    expect(recorded.trayCount).toBe("");
    const previous = click("Stop computer use");
    const stop = vi.fn();
    host.activity!({ ...actor, stop });
    previous();
    await Promise.resolve();
    expect(recorded.quits).toBe(0);
    expect(stop).not.toHaveBeenCalled();
    expect(actor.stop).not.toHaveBeenCalled();
    click("Stop computer use")();
    expect(stop).toHaveBeenCalledOnce();
    expect(labels()?.[0]).toBe("No bots working right now");
    await Promise.resolve();
    expect(recorded.quits).toBe(0);
  });

  it.each([
    ["Keep working", 0],
    ["Cancel", 2],
  ] as const)(
    "#3721: %s keeps local work available after Stop while a remote chat is focused",
    async (_choice, answer) => {
      recorded.tasks = { a: [{ key: "one", botId: "a", status: "running" } as Task] };
      const { window, host, viewer } = await session();
      await switchAway(viewer);
      const stop = vi.fn();
      host.activity!({ kind: "watching", name: "Desk", stop });
      close(window);
      emit("window-all-closed");
      expect(recorded.dockVisible).toBe(true);
      click("Stop computer use")();
      expect(stop).toHaveBeenCalledOnce();
      await Promise.resolve();
      expect(recorded.quits).toBe(0);
      recorded.ask.mockReturnValue(answer);
      expect(quit()).toBe(true);
      expect(recorded.ask).toHaveBeenCalledOnce();
      expect(recorded.runtimeUse).not.toContain("engine.stop");
      expect(recorded.windows).toHaveLength(1);
      expect(recorded.dockVisible).toBe(true);
      expect(labels()?.[0]).toBe("1 bot working on this Mac");
      expect(labels()).not.toContain("Stop computer use");
      click("Open Clawtrate")();
      expect(recorded.windows).toHaveLength(2);
      expect(viewer.get().connection.otherComputer?.current).toBe(true);
    },
  );

  it("#3348: a session ending normally restores the latest work count without stopping the bot", async () => {
    const { window, host } = await session();
    close(window);
    const stop = vi.fn();
    host.activity!({ kind: "watching", name: "Desk", stop });
    recorded.store!.update((state) => ({
      ...state,
      tasksByBot: { a: [{ key: "now", botId: "a", status: "running" } as Task] },
    }));
    await vi.waitFor(() => expect(recorded.trayCount).toBe("1"));
    expect(labels()!.slice(0, 2)).toEqual(["Desk is watching this Mac", "Stop computer use"]);
    host.activity!(null);
    expect(labels()![0]).toBe("1 bot working on this Mac");
    expect(labels()).not.toContain("Stop computer use");
    expect(stop).not.toHaveBeenCalled();
    expect(recorded.trayCreated).toBe(1);
  });

  it("#3348: if the Mac cannot show Stop, the session ends before the first action", async () => {
    const { window, host, perform } = await session();
    close(window);
    emit("window-all-closed");
    recorded.failTray = true;
    const stop = vi.fn();
    host.activity!({ kind: "bot", name: "Otto", stop });
    expect(stop).toHaveBeenCalledOnce();
    expect(await host.perform({ action: "screenshot" }, new AbortController().signal)).toEqual({
      status: "failed",
    });
    expect(perform).not.toHaveBeenCalled();
    recorded.failTray = false;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(labels()?.[0]).toBe("No bots working right now");
    expect(labels()).toContain("Open Clawtrate");
    expect(recorded.dockVisible).toBe(true);
    expect(recorded.quits).toBe(0);
  });

  it("#3348: a persistent menu failure gets one recovery attempt, then restores the Dock", async () => {
    const { window, host } = await session();
    close(window);
    emit("window-all-closed");
    // As after a start at login, which has no Dock icon until a window opens.
    recorded.dockVisible = false;
    recorded.failTray = true;
    const stop = vi.fn();
    host.activity!({ kind: "bot", name: "Otto", stop });
    expect(stop).toHaveBeenCalledOnce();
    const attempts = recorded.trayCreated;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(recorded.trayCreated).toBe(attempts + 1);
    expect(recorded.tray).toBeNull();
    expect(recorded.dockVisible).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(recorded.trayCreated).toBe(attempts + 1);
    expect(stop).toHaveBeenCalledOnce();
  });

  it.each(["before-quit", "before-quit-for-update"])(
    "#3348: %s stops the session and a late update cannot bring back the item",
    async (event) => {
      const { window, host } = await session();
      close(window);
      const stop = vi.fn();
      const actor = { kind: "controlling", name: "Desk", stop } as const;
      host.activity!(actor);
      emit(event, { preventDefault() {} });
      expect(stop).toHaveBeenCalledOnce();
      const late = vi.fn();
      host.activity!({ ...actor, stop: late });
      expect(late).toHaveBeenCalledOnce();
      emit("browser-window-created", {}, { on: () => {} });
      expect(recorded.tray).toBeNull();
    },
  );
});

describe("quitting with bots on this Mac", () => {
  const open = { botId: "a", key: "open", status: "running" } as Task;
  const other = { ...open, key: "other" };

  it("#7171: Quit and an idle install wait while this Mac still has to retry another computer's update", async () => {
    const { DesktopUpdateService } = await import("../src/main/update/service.ts");
    const install = vi.spyOn(DesktopUpdateService.prototype, "installWhenIdle");
    const machines = vi.spyOn(await import("../src/host/machines.ts"), "withMachines");
    const lists = vi.spyOn(await import("../src/main/update/computers.ts"), "startUpdateList");
    const { powerMonitor } = await import("electron");
    Object.assign(powerMonitor, { getSystemIdleTime: () => 3600 });
    onTestFinished(() => {
      Reflect.deleteProperty(powerMonitor, "getSystemIdleTime");
      vi.restoreAllMocks();
    });
    await startWith("darwin", []);
    emit("lock-screen");
    const store: Store<ClawtrateState> = (await machines.mock.results[0]!.value).client.store;
    const [, handoff] = install.mock.calls[0]!;
    const list = await vi.waitFor(() => lists.mock.results[0]!.value);
    const home = {
      id: "desk",
      name: "Office",
      current: false,
      connected: true,
      bots: [],
      tasksByBot: {},
    };
    const change = (update: NonNullable<ClawtrateState["engineUpdate"]>, ended?: true) =>
      store.update((state) => ({
        ...state,
        botHomes: [{ ...home, engineUpdate: update, ...(ended && { ended }) }],
      }));
    change({ phase: "waiting" });
    expect(handoff()).toBe("keep");
    recorded.ask.mockReturnValue(1);
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "Quitting cancels the update waiting for Office. Quit anyway?",
        buttons: ["Quit anyway", "Cancel"],
        defaultId: 1,
        cancelId: 1,
      }),
    );
    expect(recorded.runtimeUse).not.toContain("engine.stop");
    change({ phase: "updating" });
    expect(handoff()).toBe("keep");
    change({ phase: "updating", waitsForBots: true });
    expect(handoff()).toBeUndefined();
    change({ phase: "updating", stopsBots: true });
    expect(handoff()).toBeUndefined();
    change({ phase: "waiting" }, true);
    expect(handoff()).toBeUndefined();
    // Each change can write the computers' versions to the folder that is removed next.
    await list.close();
  });

  it("F-749: Keep working closes the window and leaves the open task running", async () => {
    recorded.tasks = { a: [open] };
    const window = await startWith("darwin", []);
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "Otto is still working. Quit and stop it?",
        buttons: ["Keep working", "Quit and stop", "Cancel"],
        defaultId: 0,
        cancelId: 2,
      }),
    );
    // Put away (#4760): the Dock icon brings the same window back.
    expect(window.closed).toBe(false);
    expect(recorded.calls).toContain("hide");
    expect(recorded.quits).toBe(0);
    emit("activate");
    expect(recorded.windows).toHaveLength(1);
    expect(window.visible).toBe(true);
    expect(recorded.runtimeUse).not.toContain("engine.stop");
  });

  it("F-749: Cancel leaves the window and a run in another task alone", async () => {
    recorded.tasks = { a: [{ ...open, status: "done" }, other] };
    recorded.ask.mockReturnValue(2);
    const window = await startWith("darwin", []);
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "Otto is still working. Quit and stop it?",
      }),
    );
    expect(window.closed).toBe(false);
    emit("second-instance", {}, [MAC_APP], "/");
    expect(recorded.calls).toContain("focus");
    expect(recorded.runtimeUse).not.toContain("engine.stop");
  });

  it("#6302: Quit asks about a run that waits for approval, and Cancel leaves it as it is", async () => {
    const asking = { requestId: "r", kind: "approval", prompt: "p", createdAt: 1, live: true };
    recorded.tasks = { a: [{ ...open, status: "waiting", asking } as Task] };
    recorded.ask.mockReturnValue(2);
    await startWith("darwin", []);
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Otto is waiting for approval. Quit and stop it?" }),
    );
    expect(recorded.runtimeUse).not.toContain("engine.stop");
  });

  async function readyFromMenu() {
    const info = await import("../src/main/update/build-info.ts");
    const start = vi.spyOn(info, "startDesktopUpdates");
    onTestFinished(() => start.mockRestore());
    const window = await startWith("darwin", []);
    const updates = (await start.mock.results[0]!.value) as Awaited<
      ReturnType<typeof info.startDesktopUpdates>
    >;
    const offerId = "ready";
    vi.spyOn(updates, "get").mockReturnValue({
      ...updates.get(),
      state: { kind: "verified", version: "1.2.4", offerId, size: 100 },
      install: { kind: "restart-available", offerId },
    });
    const restart = vi
      .spyOn(updates, "askRestart")
      .mockImplementation(async (_id, _seen, question) => {
        const choice = question();
        return { outcome: choice === "cancel" ? "accepted" : "invalid", snapshot: updates.get() };
      });
    const item = recorded.menu
      .flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []))
      .find((entry) => entry.label === "Check for Updates…")!;
    return {
      window,
      restart,
      press: () => {
        expect(item.enabled).not.toBe(false);
        (item.click as () => void)();
      },
    };
  }

  it("#8174: with the window closed, a menu restart still asks before stopping a working bot", async () => {
    recorded.tasks = { a: [other] };
    const { window, press, restart } = await readyFromMenu();
    window.destroy();
    recorded.sheet.mockResolvedValueOnce({ response: 0 });
    recorded.ask.mockReturnValueOnce(2);
    press();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect(recorded.sheet.mock.calls[0]![1].detail).not.toContain("unsent words");
    expect(recorded.calls).toContain("closed sheet parent");
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Otto is still working. Quit and stop it?" }),
    );
    expect(recorded.runtimeUse).not.toContain("engine.stop");
  });

  it.each(["before-quit", "shutdown", "before-quit-for-update"])(
    "#8174: the main process answers while the restart sheet is open and %s dismisses it",
    async (event) => {
      const { window, press, restart } = await readyFromMenu();
      window.show();
      window.webContents.mainFrame.url = "about:blank";
      window.webContents.emit("did-navigate", {}, "about:blank");
      const held = Promise.withResolvers<{ response: number }>();
      recorded.sheet.mockReturnValueOnce(held.promise);
      press();
      await vi.waitFor(() => expect(recorded.sheet).toHaveBeenCalledOnce());
      expect(recorded.sheet.mock.calls[0]![0]).toBe(window);
      expect(recorded.sheet.mock.calls[0]![1].detail).toContain("unsent words");
      expect(recorded.ask).not.toHaveBeenCalled();
      const at = await recorded.handlers.get("clawtrate:update:get")!({});
      expect(at).toMatchObject({ state: { kind: "verified" } });
      emit(event, { preventDefault() {} });
      expect(recorded.sheet.mock.calls[0]![1].signal?.aborted).toBe(true);
      held.resolve({ response: 0 });
      await new Promise((resolve) => setImmediate(resolve));
      press();
      expect(restart).not.toHaveBeenCalled();
      expect(recorded.sheet).toHaveBeenCalledOnce();
    },
  );

  it("#6079: the updater pauses this Mac's own engine, and a quit the person cancels lets its runs start again", async () => {
    const updating = vi.spyOn(
      await import("../src/main/update/build-info.ts"),
      "startDesktopUpdates",
    );
    onTestFinished(() => updating.mockRestore());
    recorded.tasks = { a: [other] };
    recorded.ask.mockReturnValue(2);
    await startWith("darwin", []);
    const paused = () => recorded.runtimeUse.filter((use) => use.startsWith("engine.pauseRuns"));
    await updating.mock.calls[0]![0].pauseRuns!(true);
    expect(paused()).toEqual(["engine.pauseRuns true"]);
    expect(quit()).toBe(true);
    expect(paused()).toEqual(["engine.pauseRuns true", "engine.pauseRuns false"]);
  });

  it.each(["query-session-end", "session-end"])(
    "#6093: this computer's engine starts no run once a window hears %s",
    async (name) => {
      await startWith("win32", []);
      const heard = new Map<string, () => void>();
      const on = (event: string, listener: () => void) => heard.set(event, listener);
      emit("browser-window-created", {}, { on, hookWindowMessage() {} });
      const paused = () => recorded.runtimeUse.filter((use) => use.includes("pauseRuns"));
      expect(paused()).toEqual([]);
      heard.get(name)!();
      expect(paused()).toEqual(["engine.pauseRuns true"]);
    },
  );

  it("F-749: Quit and stop counts bots once and asks only once through shutdown", async () => {
    recorded.tasks = { a: [open, other], b: [{ ...open, botId: "b", key: "third" }] };
    recorded.ask.mockReturnValue(1);
    await startWith("darwin", []);
    const answered = new Promise<void>((done) => setImmediate(done));
    expect(quit()).toBe(true);
    await answered;
    expect(recorded.quits).toBe(0);
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    await gone();
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "2 bots are still working. Quit and stop them?",
      }),
    );
    expect(recorded.runtimeUse).toContain("engine.stop");
  });

  it("F-749: an idle Mac quits without asking", async () => {
    recorded.tasks = { a: [{ ...open, status: "done" }] };
    await startWith("darwin", []);
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#5123: with an engine that is down already, the first quit ends the app", async () => {
    await startWith("darwin", []);
    // Command-Q comes from macOS: what is already settled runs before Electron takes the event's
    // answer, and a quit asked for by then is lost with the one that was held.
    const answered = new Promise((resolve) => setImmediate(resolve));
    expect(quit()).toBe(true);
    await answered;
    expect(recorded.runtimeUse).toContain("engine.stop");
    expect(recorded.quits).toBe(0);
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(quit()).toBe(false);
  });

  it.each([
    ["an engine that is down already", false],
    ["its own engine at work", true],
  ])("#5123: with %s, a restart to update ends the app and asks nothing", async (_, working) => {
    recorded.tasks = { a: [open] };
    const stopped = Promise.withResolvers<void>();
    if (working) recorded.engineStop = stopped.promise;
    const window = await startWith("darwin", []);
    // As Electron's updater does it on a Mac: the windows close, it says so again, and only then
    // macOS ends the app.
    emit("before-quit-for-update");
    window.close();
    expect(window.closed).toBe(true);
    emit("before-quit-for-update");
    expect(recorded.quits).toBe(0);
    expect(quit()).toBe(true);
    await vi.waitFor(() => expect(recorded.runtimeUse).toContain("engine.stop"));
    if (working) {
      await new Promise((resolve) => setImmediate(resolve));
      expect(recorded.quits).toBe(0);
      stopped.resolve();
    }
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(quit()).toBe(false);
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("F-749: shutdown or logout never waits for an answer", async () => {
    recorded.tasks = { a: [open] };
    await startWith("darwin", []);
    emit("shutdown");
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  const turn = () => new Promise((resolve) => setImmediate(resolve));
  /** Otto works in the window in sight, and Quit was pressed: its question stands there. */
  async function asked() {
    recorded.tasks = { a: [open] };
    const window = await startWith("darwin", []);
    window.show();
    let end!: (response: number) => void;
    recorded.sheet.mockImplementation(
      (_window, { signal }) =>
        new Promise((resolve) => {
          end = (response) => resolve({ response });
          // Taken away by the app, it ends as cancelled.
          signal?.addEventListener("abort", () => end(2));
        }),
    );
    expect(quit()).toBe(true);
    expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(
      window,
      expect.objectContaining({
        message: "Otto is still working. Quit and stop it?",
        buttons: ["Keep working", "Quit and stop", "Cancel"],
        defaultId: 0,
        cancelId: 2,
      }),
    );
    return {
      window,
      async answer(response: number) {
        end(response);
        await turn();
      },
      ends: () =>
        recorded.store!.update((state) => ({
          ...state,
          tasksByBot: { a: [{ ...open, status: "done" }] },
        })),
    };
  }
  /** The app has gone: its next quit is held by nothing. */
  const gone = () => vi.waitFor(() => expect(quit()).toBe(false));

  it("#6308: the chat goes on behind the question, and Quit and stop still quits once the run is over", async () => {
    const { window, answer, ends } = await asked();
    const sender = window.webContents;
    const send = vi.spyOn(sender, "send");
    await recorded.handlers.get("clawtrate:hello")!({ sender });
    ends();
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        "clawtrate:state-patch",
        { tasksByBot: { set: { a: [expect.objectContaining({ status: "done" })] } } },
        expect.any(String),
      ),
    );
    expect(recorded.quits).toBe(0);
    await answer(1);
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    await gone();
    expect(recorded.runtimeUse).toContain("engine.stop");
    expect(recorded.sheet).toHaveBeenCalledOnce();
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#6308: Keep working on the window's question closes the window, and the run goes on", async () => {
    const { window, answer } = await asked();
    expect(recorded.calls).not.toContain("hide");
    await answer(0);
    expect(recorded.calls).toContain("hide");
    expect([window.closed, recorded.quits]).toEqual([false, 0]);
    expect(recorded.runtimeUse).not.toContain("engine.stop");
  });

  it("#6308: a second quit while the question stands on the window asks nothing, and one after Cancel asks again", async () => {
    const { window, answer } = await asked();
    expect(quit()).toBe(true);
    expect(recorded.sheet).toHaveBeenCalledOnce();
    await answer(2);
    expect([window.visible, recorded.quits]).toEqual([true, 0]);
    expect(quit()).toBe(true);
    expect(recorded.sheet).toHaveBeenCalledTimes(2);
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it.each(["shutdown", "before-quit-for-update"])(
    "#6308: %s takes the question off the window and goes ahead without an answer",
    async (event) => {
      await asked();
      const { signal } = recorded.sheet.mock.calls[0]![1];
      expect(signal!.aborted).toBe(false);
      emit(event);
      expect(signal!.aborted).toBe(true);
      await gone();
      expect(recorded.runtimeUse).toContain("engine.stop");
      expect(recorded.sheet).toHaveBeenCalledOnce();
      expect(recorded.ask).not.toHaveBeenCalled();
    },
  );

  /** The page says that the words of Otto's main task can't be kept. */
  const loses = ({ webContents }: FakeWindow, lost: unknown = ["engine:none|agent:a:main"]) =>
    recorded.handlers.get("clawtrate:unsent")!(
      { sender: webContents, senderFrame: webContents.mainFrame },
      true,
      lost,
    );
  it("#7988: Quit asks once for the current window's edited pages and attachments and Cancel keeps the window", async () => {
    recorded.tasks = { a: [{ ...open, status: "done" }] };
    recorded.ask.mockReturnValue(1);
    const window = await startWith("darwin", []);
    const { webContents } = window;
    recorded.handlers.get("clawtrate:unsent")!(
      { sender: webContents, senderFrame: webContents.mainFrame },
      true,
      [],
      0,
      { pages: 2, files: 1 },
    );
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "Quit and lose 1 unsent attachment and changes on 2 pages?",
        buttons: ["Quit anyway", "Cancel"],
        defaultId: 1,
        cancelId: 1,
      }),
    );
    expect([window.closed, recorded.quits]).toEqual([false, 0]);
    webContents.emit("render-process-gone", {}, { reason: "crashed" });
    quit();
    expect(recorded.ask).toHaveBeenCalledOnce();
    await gone();
  });

  const LOSES = "Some of your words can't be kept. Quit and lose them?";

  it("#6988: Quit asks about words that can't be kept, and Cancel, its default, leaves the app as it is", async () => {
    recorded.tasks = { a: [{ ...open, status: "done" }] };
    recorded.ask.mockReturnValue(1);
    const window = await startWith("darwin", []);
    loses(window);
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ...{ message: LOSES, detail: expect.stringMatching(/^They're in /) },
        ...{ buttons: ["Quit anyway", "Cancel"], defaultId: 1, cancelId: 1 },
      }),
    );
    expect([window.closed, recorded.quits]).toEqual([false, 0]);
    expect(recorded.calls).not.toContain("hide");
    // Kept by now, or anything but a list: nothing to ask.
    for (const none of [[], "engine:none|t1"]) {
      loses(window, none);
      quit();
    }
    expect(recorded.ask).toHaveBeenCalledOnce();
  });

  it.each([
    ["shutdown", (_window: FakeWindow) => emit("shutdown"), true],
    ["its window closing", (window: FakeWindow) => window.destroy(), false],
  ] as const)(
    "#9443: a question of two buttons on the window, ended by %s, answers as one of three does",
    async (_, ends, goes) => {
      const window = await startWith("darwin", []);
      window.show();
      loses(window);
      recorded.sheet.mockImplementation(
        (_window, { signal, cancelId }) =>
          new Promise((resolve) =>
            signal?.addEventListener("abort", () => resolve({ response: cancelId! })),
          ),
      );
      expect(quit()).toBe(true);
      expect(recorded.sheet).toHaveBeenCalledOnce();
      ends(window);
      // The held quit goes on by itself, or not at all.
      if (goes) await vi.waitFor(() => expect(recorded.quits).toBe(1));
      for (let turns = 0; turns < 3; turns += 1) await turn();
      expect(recorded.quits).toBe(goes ? 1 : 0);
      expect(recorded.ask).not.toHaveBeenCalled();
    },
  );

  it("#6988: Quit anyway quits, asked once", async () => {
    recorded.ask.mockReturnValue(0);
    loses(await startWith("darwin", []));
    expect(quit()).toBe(true);
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    await gone();
    expect(recorded.ask).toHaveBeenCalledOnce();
  });

  it.each<[string, (window: FakeWindow) => void]>([
    ["crashed", (win) => win.webContents.emit("render-process-gone", {}, { reason: "crashed" })],
    ["loads again", (win) => void commit(win, PAGE)],
    ["is still to load", (win) => void commit(win, "data:text/html,")],
    ["goes as the Mac shuts down", () => emit("shutdown")],
  ])("#6988: a quit asks and waits for nothing once the page %s", async (_, goes) => {
    const window = await startWith("darwin", []);
    loses(window);
    goes(window);
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    await gone();
    expect(recorded.ask).not.toHaveBeenCalled();
    expect(recorded.sheet).not.toHaveBeenCalled();
  });

  it.each([
    ["put away", (window: FakeWindow) => window.close()],
    ["minimized", (window: FakeWindow) => (window.minimized = true)],
  ])("#6308: with the window %s, the question is asked as before", async (_, leave) => {
    recorded.tasks = { a: [open] };
    recorded.ask.mockReturnValue(2);
    const window = await startWith("darwin", []);
    window.show();
    leave(window);
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledOnce();
    expect(recorded.sheet).not.toHaveBeenCalled();
  });

  it("#6308: a window that goes with the question on it leaves the next quit to ask", async () => {
    const { window } = await asked();
    recorded.ask.mockReturnValue(2);
    window.destroy();
    await turn();
    expect(quit()).toBe(true);
    expect(recorded.ask).toHaveBeenCalledOnce();
  });
});

describe("leaving Clawtrate on Windows", () => {
  const open = { botId: "a", key: "open", status: "running" } as Task;
  const done = { ...open, status: "done" } as Task;
  const asking = { requestId: "r", kind: "approval", prompt: "p", createdAt: 1, live: true };
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  type Edits = { pages: number; files: number; marks?: string[] };
  /** What the page says would be lost: drafts by their keys, app entries, pages and files. */
  const says = ({ webContents }: FakeWindow, lost: string[], edits?: Edits) =>
    recorded.handlers.get("clawtrate:unsent")!(
      { sender: webContents, senderFrame: webContents.mainFrame },
      true,
      lost,
      0,
      edits,
    );
  /** Windows tells every window that it may end the session. */
  const sessionEnds = (event = "query-session-end") => {
    for (const window of recorded.windows) window.listeners.get(event)!();
  };
  /** Windows tells every window (WM_ENDSESSION) whether the session ends after all. */
  const sessionSettled = (ends: boolean) => {
    for (const window of recorded.windows)
      window.listeners.get("message 22")!(Buffer.from([Number(ends), 0, 0, 0, 0, 0, 0, 0]));
  };
  const pauses = () => recorded.runtimeUse.filter((use) => use.includes("pauseRuns"));

  /** Clawtrate on Windows with its window in sight; `answer` presses a button of its question. */
  async function onWindows(tasks: Task[] = [done]) {
    const updating = vi.spyOn(
      await import("../src/main/update/build-info.ts"),
      "startDesktopUpdates",
    );
    onTestFinished(() => updating.mockRestore());
    recorded.tasks = { a: tasks };
    const answers: ((response: number) => void)[] = [];
    recorded.sheet.mockImplementation(
      (_window, { signal, cancelId }) =>
        new Promise((resolve) => {
          answers.push((response) => resolve({ response }));
          // Taken away by the app, or by one that was away already, it ends as cancelled.
          if (signal?.aborted) resolve({ response: cancelId! });
          signal?.addEventListener("abort", () => resolve({ response: cancelId! }));
        }),
    );
    const window = await startWith("win32", []);
    // As Electron says it of each window made. The session's end is told to windows alone.
    emit("browser-window-created", {}, window);
    window.show();
    await vi.waitFor(() => expect(updating).toHaveBeenCalled());
    const updates = await updating.mock.results[0]!.value;
    return {
      window,
      options: updating.mock.calls[0]![0],
      async answer(response: number) {
        answers.at(-1)!(response);
        await turn();
      },
      /** What Restart to Update asks, as the updater holds it. */
      async restart() {
        const ask = vi.spyOn(updates, "askRestart").mockResolvedValue({} as never);
        await recorded.handlers.get("clawtrate:update:restart")!({}, "offer", 1);
        return ask.mock.lastCall![2] as () => unknown;
      },
      /** Restart to Update under way, until the test calls what this answers with. */
      restarting() {
        const held = Promise.withResolvers<never>();
        vi.spyOn(updates, "askRestart").mockReturnValue(held.promise);
        const restart = recorded.handlers.get("clawtrate:update:restart")!({}, "offer", 1);
        return async () => {
          held.resolve({} as never);
          await restart;
        };
      },
    };
  }
  const question = (message: string, stop: string) =>
    expect.objectContaining({
      message,
      ...{ buttons: [stop, "Cancel"], defaultId: 1, cancelId: 1, noLink: true },
    });
  const WORKING = question("Otto is still working. Quit and stop it?", "Quit and stop");
  const stopped = () => recorded.runtimeUse.includes("engine.stop");

  const LOST = "Some of your words can't be kept. Quit and lose them?";
  const CASES: [string, Task, [string[], Edits?] | null, string, string][] = [
    ["a bot works", open, null, "Otto is still working. Quit and stop it?", "Quit and stop"],
    [
      "a bot waits for approval",
      { ...open, status: "waiting", asking } as Task,
      null,
      "Otto is waiting for approval. Quit and stop it?",
      "Quit and stop",
    ],
    [
      "a bot waits for an answer",
      {
        ...{ ...open, status: "waiting", liveHiddenQuestion: true },
        asking: { ...asking, kind: "question" },
      } as Task,
      null,
      "Otto is waiting for a hidden answer. Quit and stop it?",
      "Quit and stop",
    ],
    [
      "a page has unsaved changes",
      done,
      [[], { pages: 1, files: 0 }],
      "Quit and lose changes on 1 page?",
      "Quit anyway",
    ],
    [
      "an attachment has no saved copy",
      done,
      [[], { pages: 0, files: 1 }],
      "Quit and lose 1 unsent attachment?",
      "Quit anyway",
    ],
    [
      "a message is unsent or may not have arrived",
      done,
      [["engine:none|agent:a:main"]],
      LOST,
      "Quit anyway",
    ],
  ];

  describe.each(CASES)("while %s", (_, task, unsaved, message, stop) => {
    it("#8609: closing the window asks on it, and Cancel leaves everything as it is", async () => {
      const { window, answer } = await onWindows([task]);
      if (unsaved) says(window, ...unsaved);
      window.close();
      expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(window, question(message, stop));
      expect(JSON.stringify(recorded.sheet.mock.calls[0]![1])).not.toContain("Mac");
      expect(window.closed).toBe(false);
      await answer(1);
      expect([window.closed, window.visible, recorded.quits, stopped()]).toEqual([
        ...[false, true],
        ...[0, false],
      ]);
    });

    it("#8609: Exit asks on the window, and Cancel leaves everything as it is", async () => {
      const { window, answer } = await onWindows([task]);
      if (unsaved) says(window, ...unsaved);
      expect(quit()).toBe(true);
      expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(window, question(message, stop));
      await answer(1);
      expect([window.closed, recorded.quits, stopped()]).toEqual([false, 0, false]);
    });

    it("#8609: Restart to Update asks what its own window hasn't, and hears Cancel", async () => {
      const { window, answer, restart } = await onWindows([task]);
      const [lost, edits] = unsaved ?? [];
      if (lost) says(window, lost);
      const ask = await restart();
      // Pages and files are in the window's own confirmation. These came after it.
      if (edits) {
        expect(await ask()).toBeUndefined();
        expect(recorded.sheet).not.toHaveBeenCalled();
        says(window, [], edits);
      }
      const answered = ask();
      expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(window, question(message, stop));
      await answer(1);
      expect(await answered).toBe("cancel");
      expect([window.closed, recorded.quits, stopped()]).toEqual([false, 0, false]);
    });
  });

  it("#8609: with nothing to stop or lose, the window closes and the app quits without a question", async () => {
    const { window } = await onWindows();
    window.close();
    expect([window.closed, recorded.quits]).toEqual([true, 1]);
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    expect(recorded.sheet).not.toHaveBeenCalled();
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#8609: Quit and stop quits, asked once, also when the window is closed again meanwhile", async () => {
    const { window, answer } = await onWindows([open]);
    window.close();
    window.close();
    expect(quit()).toBe(true);
    expect(window.closed).toBe(false);
    await answer(0);
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    // The quit it asked for is held once, for the engine to stop, and then goes through.
    expect(quit()).toBe(true);
    await vi.waitFor(() => expect(recorded.quits).toBe(2));
    expect(quit()).toBe(false);
    window.close();
    expect(window.closed).toBe(true);
    expect(stopped()).toBe(true);
    expect(recorded.sheet).toHaveBeenCalledOnce();
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#8609: a bot that begins to work behind the question is asked about before the quit", async () => {
    const { window, answer } = await onWindows([open]);
    window.close();
    recorded.store!.update((state) => ({
      ...state,
      tasksByBot: { a: [open], b: [{ ...open, botId: "b" }] },
    }));
    await answer(0);
    await vi.waitFor(() => expect(recorded.sheet).toHaveBeenCalledTimes(2));
    expect(recorded.sheet).toHaveBeenLastCalledWith(
      window,
      question("2 bots are still working. Quit and stop them?", "Quit and stop"),
    );
    await answer(1);
    expect([window.closed, recorded.quits, stopped()]).toEqual([false, 0, false]);
  });

  it("#8609: a bot that begins to work behind Restart's question is asked about before the installer", async () => {
    const { answer, restart } = await onWindows([open]);
    const ask = await restart();
    const first = ask();
    recorded.store!.update((state) => ({
      ...state,
      tasksByBot: { a: [open], b: [{ ...open, botId: "b" }] },
    }));
    // A quit asked for meanwhile is no second question.
    expect(quit()).toBe(true);
    await answer(0);
    expect(await first).toBeUndefined();
    const second = ask();
    await answer(0);
    // Its yes needs a new pause and a last look, which asks nothing.
    expect(await second).toBe("again");
    expect(await ask()).toBeUndefined();
    expect(recorded.sheet).toHaveBeenCalledTimes(2);
    expect(recorded.quits).toBe(0);
  });

  it("#8655: Restart to Update says how much to free when the update doesn't fit, and holds nothing", async () => {
    const room = await import("../src/main/update/windows-room.ts");
    const look = vi.spyOn(room, "updateShortfall").mockResolvedValue(null);
    onTestFinished(() => {
      look.mockRestore();
      vi.unstubAllEnvs();
    });
    const { window, options } = await onWindows();
    vi.stubEnv("TEMP", "second");
    vi.stubEnv("TMP", "first");
    const file = { path: "setup.exe" } as Parameters<NonNullable<typeof options.hasRoom>>[0];
    expect(await options.hasRoom!(file)).toBe(true);
    expect(recorded.sheet).not.toHaveBeenCalled();
    look.mockResolvedValue({ drive: "C:", bytes: 120 * 1024 * 1024 });
    // Answered while its words still show.
    expect(await options.hasRoom!(file)).toBe(false);
    const running = dirname(process.execPath);
    expect(look).toHaveBeenLastCalledWith("setup.exe", running, "first");
    vi.stubEnv("TMP", "");
    look.mockResolvedValue(null);
    await options.hasRoom!(file);
    expect(look).toHaveBeenLastCalledWith("setup.exe", running, "second");
    expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(
      window,
      expect.objectContaining({
        message: "There isn't enough room on drive C: for the update.",
        detail: "Free up about 150 MB there, then choose Restart to Update again.",
      }),
    );
  });

  it("#8609: once the installer has started, the app quits for it without asking again", async () => {
    const { window, options } = await onWindows([open]);
    options.quitAfterLaunch!();
    expect(recorded.quits).toBe(1);
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    window.close();
    expect(window.closed).toBe(true);
    expect(recorded.sheet).not.toHaveBeenCalled();
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#8609: a minimized window comes back with the question on it", async () => {
    const { window } = await onWindows([open]);
    window.minimized = true;
    recorded.calls.length = 0;
    window.close();
    expect(recorded.calls).toEqual(["restore", "show", "focus"]);
    expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(window, WORKING);
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#8609: once the session ends, leaving asks nothing", async () => {
    const { window, restart } = await onWindows([open]);
    sessionEnds();
    sessionEnds("session-end");
    expect(await (await restart())()).toBeUndefined();
    window.close();
    expect(window.closed).toBe(true);
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    expect(recorded.sheet).not.toHaveBeenCalled();
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#8609: the end of the session takes the question away, stops no bot and keeps its runs paused", async () => {
    const { window } = await onWindows([open]);
    window.close();
    recorded.runtimeUse.length = 0;
    sessionEnds();
    await turn();
    expect(recorded.sheet.mock.calls[0]![1].signal!.aborted).toBe(true);
    expect([window.closed, recorded.quits]).toEqual([false, 0]);
    expect(recorded.runtimeUse).toContain("engine.pauseRuns true");
    expect(recorded.runtimeUse).not.toContain("engine.pauseRuns false");
    expect(stopped()).toBe(false);
  });

  it("#8609: the end of the session takes Restart's question away as Cancel, and its runs stay paused", async () => {
    const { restart, options } = await onWindows([open]);
    const answered = (await restart())();
    recorded.runtimeUse.length = 0;
    sessionEnds();
    expect(await answered).toBe("cancel");
    await options.pauseRuns!(false);
    expect(recorded.runtimeUse).not.toContain("engine.pauseRuns false");
  });

  it.each([
    ["before Windows says it was cancelled", false],
    ["once Windows has said it was cancelled", true],
  ])(
    "#8609: a sign-out the person cancels doesn't keep closing or Restart from asking, %s",
    async (_when, settled) => {
      const { window, answer, restart } = await onWindows([open]);
      window.close();
      sessionEnds();
      await turn();
      if (settled) sessionSettled(false);
      window.close();
      expect(window.closed).toBe(false);
      expect(recorded.sheet).toHaveBeenCalledTimes(2);
      expect(recorded.sheet.mock.calls[1]![1].signal!.aborted).toBe(false);
      await answer(1);
      const asked = (await restart())();
      expect(recorded.sheet).toHaveBeenCalledTimes(3);
      await answer(1);
      expect(await asked).toBe("cancel");
      expect([window.closed, recorded.quits, stopped()]).toEqual([false, 0, false]);
    },
  );

  it("#8609: runs start again when the person cancels the sign-out, and not when the session ends", async () => {
    const { options } = await onWindows([open]);
    sessionEnds();
    sessionSettled(true);
    expect(pauses()).toEqual(["engine.pauseRuns true"]);
    sessionSettled(false);
    expect(pauses()).toEqual(["engine.pauseRuns true", "engine.pauseRuns false"]);
    // A pause of the updater's is let go of again too.
    await options.pauseRuns!(false);
    expect(pauses()).toHaveLength(3);
  });

  it("#8652: a sign-out the person cancels while Restart checks the file lets runs start at once", async () => {
    const { options, restarting } = await onWindows();
    const end = restarting();
    await turn();
    sessionEnds();
    sessionSettled(false);
    expect(pauses()).toEqual(["engine.pauseRuns true", "engine.pauseRuns false"]);
    // A pause of Restart's own is left to it.
    await options.pauseRuns!(true);
    sessionEnds();
    sessionSettled(false);
    expect(pauses().slice(2)).toEqual(["engine.pauseRuns true", "engine.pauseRuns true"]);
    await options.pauseRuns!(false);
    expect(pauses().at(-1)).toBe("engine.pauseRuns false");
    await end();
  });

  it("#8652: the end of the session leaves answers to the installer's start, and a failed one has them work again", async () => {
    const { options } = await onWindows();
    void options.pauseRuns!(true, false, true);
    sessionEnds();
    await options.pauseRuns!(false);
    expect(pauses()).toEqual([
      "engine.pauseRuns true and answers",
      "engine.pauseRuns true and answers",
      // The session may still end, so the runs wait on.
      "engine.pauseRuns true",
    ]);
  });

  it("#8652: a sign-out cancelled while Clawtrate quits for the installer lets no answer through", async () => {
    const { options } = await onWindows();
    await options.pauseRuns!(true, false, true);
    options.quitAfterLaunch!();
    sessionEnds();
    sessionSettled(false);
    expect(new Set(pauses())).toEqual(new Set(["engine.pauseRuns true and answers"]));
  });

  it("#8652: an answer that came just before answers were held is in Restart's last look", async () => {
    const { options } = await onWindows();
    const reads = () => recorded.runtimeUse.filter((use) => use === "client.readNow").length;
    await options.pauseRuns!(true);
    const before = reads();
    // Nothing is known of an engine that doesn't answer, so the installer doesn't start.
    expect(await options.pauseRuns!(true, false, true)).toBe(false);
    expect(reads()).toBe(before + 1);
  });

  it("#8652: answers work while Restart's last look asks its question", async () => {
    const { options, restart, answer } = await onWindows([open]);
    const ask = await restart();
    void options.pauseRuns!(true, false, true);
    const asked = ask();
    expect(pauses()).toEqual(["engine.pauseRuns true and answers", "engine.pauseRuns true"]);
    await answer(1);
    expect(await asked).toBe("cancel");
  });

  it("#8609: a crashed page doesn't hide a bot at work, and what only the page knew isn't asked about", async () => {
    const { window, answer } = await onWindows([open]);
    says(window, [], { pages: 1, files: 1 });
    window.webContents.crashed = true;
    window.webContents.emit("render-process-gone");
    window.close();
    expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(window, WORKING);
    expect(recorded.sheet.mock.calls[0]![1].detail).toBeUndefined();
    await answer(1);
    expect(window.closed).toBe(false);
    recorded.store!.update((state) => ({ ...state, tasksByBot: { a: [done] } }));
    window.close();
    expect(window.closed).toBe(true);
    expect(recorded.sheet).toHaveBeenCalledOnce();
  });

  it("#8609: a question that can't be shown is Cancel, and the next close asks again and can quit", async () => {
    const { window, answer } = await onWindows([open]);
    recorded.sheet.mockRejectedValueOnce(new Error("no dialog"));
    window.close();
    await turn();
    expect([window.closed, recorded.quits, stopped()]).toEqual([false, 0, false]);
    window.close();
    expect(recorded.sheet).toHaveBeenCalledTimes(2);
    await answer(0);
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
  });

  it("#8609: Restart's question that can't be shown is Cancel, and Restart asks again", async () => {
    const { answer, restart } = await onWindows([open]);
    recorded.sheet.mockRejectedValueOnce(new Error("no dialog"));
    const ask = await restart();
    expect(await ask()).toBe("cancel");
    const again = ask();
    expect(recorded.sheet).toHaveBeenCalledTimes(2);
    await answer(0);
    expect(await again).toBeUndefined();
  });

  it("#8609: with its window gone Restart's question is Cancel, a late yes counts for nothing, and the app can quit", async () => {
    const { window, answer, restart } = await onWindows([open]);
    const heard = vi.fn();
    void Promise.resolve((await restart())()).then(heard);
    window.destroy();
    await turn();
    expect(heard).toHaveBeenCalledExactlyOnceWith("cancel");
    await answer(0);
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    expect(recorded.sheet).toHaveBeenCalledOnce();
  });

  it("#8609: while Restart asks and hands over, a close or a quit does nothing, and after it asks", async () => {
    const { window, restarting } = await onWindows([open]);
    const end = restarting();
    await turn();
    window.close();
    expect(quit()).toBe(true);
    expect(window.closed).toBe(false);
    expect(recorded.sheet).not.toHaveBeenCalled();
    // Its pause is Restart's own to let go of.
    expect(pauses()).toEqual([]);
    await end();
    window.close();
    expect(recorded.sheet).toHaveBeenCalledExactlyOnceWith(window, WORKING);
  });

  it.each(["closing", "Restart"])(
    "#8609: another run of the same bot behind the question of %s is asked about too",
    async (way) => {
      const { window, answer, restart } = await onWindows([open]);
      const ask = way === "Restart" ? await restart() : () => window.close();
      const first = ask();
      recorded.store!.update((state) => ({
        ...state,
        tasksByBot: { a: [done, { ...open, key: "other", status: "waiting", asking } as Task] },
      }));
      await answer(0);
      await first;
      if (way === "Restart") void ask();
      await vi.waitFor(() => expect(recorded.sheet).toHaveBeenCalledTimes(2));
      expect(recorded.sheet).toHaveBeenLastCalledWith(
        window,
        question("Otto is waiting for approval. Quit and stop it?", "Quit and stop"),
      );
      expect(recorded.quits).toBe(0);
    },
  );

  it("#8609: a run that takes a picture of the window quits without a question", async () => {
    const { window } = await onWindows([open]);
    vi.stubEnv("CLAWTRATE_SCREENSHOT", "/nowhere/shot.png");
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    window.close();
    expect(window.closed).toBe(true);
    expect(recorded.sheet).not.toHaveBeenCalled();
    expect(recorded.ask).not.toHaveBeenCalled();
  });

  it("#8609: a start that isn't through asks once its engine has a bot at work, also with no window in sight", async () => {
    recorded.tasks = { a: [open] };
    const held = Promise.withResolvers<void>();
    const info = await import("../src/main/update/build-info.ts");
    const start = info.startDesktopUpdates;
    // The engine is there with its bot at work, and the rest of the start waits.
    const updating = vi.spyOn(info, "startDesktopUpdates").mockImplementation(async (...args) => {
      await held.promise;
      return start(...args);
    });
    onTestFinished(() => updating.mockRestore());
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    recorded.packaged = true;
    recorded.handlers.clear();
    await import("../src/main/index.ts");
    await vi.waitFor(() => expect(updating).toHaveBeenCalled());
    const window = recorded.windows[0]!;
    /** Whether the app keeps a window that is about to close. */
    const kept = () => {
      const preventDefault = vi.fn();
      window.listeners.get("close")!({ preventDefault });
      return preventDefault.mock.calls.length > 0;
    };
    recorded.sheet.mockResolvedValue({ response: 1 });
    expect(window.visible).toBe(false);
    expect(kept()).toBe(true);
    expect(recorded.sheet).toHaveBeenLastCalledWith(WORKING);
    await turn();
    window.show();
    expect(kept()).toBe(true);
    expect(recorded.sheet).toHaveBeenLastCalledWith(window, WORKING);
    await turn();
    // With no window left, Cancel would leave the app running unseen.
    window.destroy();
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    expect(recorded.sheet).toHaveBeenCalledTimes(2);
    held.resolve();
  });

  it("#8609: on Linux closing the window with a bot at work still closes it, and the quit asks nothing", async () => {
    recorded.tasks = { a: [open] };
    const window = await startWith("linux", []);
    says(window, ["engine:none|agent:a:main"], { pages: 1, files: 1 });
    window.close();
    expect(window.closed).toBe(true);
    quit();
    await vi.waitFor(() => expect(stopped()).toBe(true));
    expect(recorded.sheet).not.toHaveBeenCalled();
    expect(recorded.ask).not.toHaveBeenCalled();
  });
});

describe("the notifications a quit leaves on a Mac", () => {
  it("#3938: the notification that opened the app and its own engine reach the notifications, which stop as a quit begins, before the computers go, and not when it is cancelled", async () => {
    const start = vi.spyOn(await import("../src/main/notifications.ts"), "startNotifications");
    onTestFinished(() => start.mockRestore());
    let listening!: () => void;
    recorded.engineReady = new Promise<void>((resolve) => (listening = resolve));
    recorded.tasks = { a: [{ botId: "a", key: "open", status: "running" } as Task] };
    const opening = startWith("darwin", []);
    await vi.waitFor(() => expect(recorded.events.has("ready")).toBe(true));
    emit("ready", {}, { identifier: "the one clicked" });
    listening();
    await opening;
    const [options] = start.mock.calls[0]!;
    expect(options).toMatchObject({ openedWith: "the one clicked" });
    expect(options).toHaveProperty("ownEngine");
    const stop = vi.spyOn(start.mock.results[0]!.value as { stop(): void }, "stop");

    recorded.ask.mockReturnValue(2);
    quit();
    expect(stop).not.toHaveBeenCalled();
    recorded.ask.mockReturnValue(1);
    quit();
    expect(stop).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    // Electron asks again once the engine has caught up.
    expect(quit()).toBe(true);
    expect(stop).toHaveBeenCalledOnce();
    expect(recorded.runtimeUse).not.toContain("engine.stop");
    await vi.waitFor(() => expect(recorded.quits).toBe(2));
  });

  /** The app started on `os`, with one question's notification to leave, and what it holds at a quit. */
  async function leavingOne(os: NodeJS.Platform, packaged = true) {
    const held = vi.fn();
    const load = vi
      .spyOn(await import("../src/main/notices.ts"), "loadNotices")
      .mockReturnValue(held);
    const start = vi.spyOn(await import("../src/main/notifications.ts"), "startNotifications");
    const updating = vi.spyOn(
      await import("../src/main/update/build-info.ts"),
      "startDesktopUpdates",
    );
    onTestFinished(() => {
      for (const spy of [load, start, updating]) spy.mockRestore();
    });
    await startWith(os, [], packaged);
    const notifications = start.mock.results[0]!.value as { stop(): string[] };
    vi.spyOn(notifications, "stop").mockReturnValue(["the question's"]);
    const updates = (await updating.mock.results[0]!.value) as { readonly handedOff: boolean };
    return { held, load, updates };
  }

  it("#3938: what a quit leaves is held once, at the quit's end, and not as it begins or when it is cancelled", async () => {
    recorded.tasks = { a: [{ botId: "a", key: "open", status: "running" } as Task] };
    const { held } = await leavingOne("darwin");
    recorded.ask.mockReturnValue(2);
    quit();
    expect(held).not.toHaveBeenCalled();
    recorded.ask.mockReturnValue(1);
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(quit()).toBe(true);
    await vi.waitFor(() => expect(recorded.quits).toBe(2));
    expect(quit()).toBe(false);
    expect(held).not.toHaveBeenCalled();
    emit("quit");
    expect(held).toHaveBeenCalledExactlyOnceWith(["the question's"]);
  });

  it("#3938: a quit that restarts the app for an update holds nothing", async () => {
    const { held, updates } = await leavingOne("darwin");
    Object.defineProperty(updates, "handedOff", { value: true });
    emit("before-quit-for-update");
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    emit("quit");
    expect(held).not.toHaveBeenCalled();
  });

  it.each([
    ["a development build", "darwin", false],
    ["Windows", "win32", true],
  ] as const)(
    "#3938: %s never loads the module that holds notifications",
    async (_name, os, packaged) => {
      const { held, load } = await leavingOne(os, packaged);
      emit("quit");
      expect(load).not.toHaveBeenCalled();
      expect(held).not.toHaveBeenCalled();
    },
  );

  it("#3938: on Windows the notifications stop at the quit's end, as before", async () => {
    const start = vi.spyOn(await import("../src/main/notifications.ts"), "startNotifications");
    onTestFinished(() => start.mockRestore());
    await startWith("win32", []);
    const stop = vi.spyOn(start.mock.results[0]!.value as { stop(): void }, "stop");
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(stop).not.toHaveBeenCalled();
    emit("quit");
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe("the desktop window's size and position", () => {
  it("F-736: starts at the default size and reopens at the last normal bounds", async () => {
    const window = await startWith("darwin", []);
    expect(window.bounds).toEqual({ width: 1320, height: 840 });
    window.bounds = { x: -1200, y: 50, width: 1050, height: 660 };
    close(window);
    emit("activate");
    expect(recorded.windows[1]!.bounds).toEqual(window.bounds);
  });

  it("F-736: keeps a normal move and resize when the window closes minimized", async () => {
    const window = await startWith("darwin", []);
    const path = join(dataDir, "window-bounds.json");
    const bounds = { x: 90, y: 80, width: 1050, height: 660 };
    vi.useFakeTimers();
    try {
      window.bounds = { ...bounds, width: 1100 };
      window.listeners.get("move")!();
      window.bounds = bounds;
      window.listeners.get("resize")!();
      expect(existsSync(path)).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(bounds);
      window.minimized = true;
      window.bounds = { x: 0, y: 0, width: 0, height: 0 };
      close(window);
      emit("activate");
      expect(recorded.windows[1]!.bounds).toEqual(bounds);
    } finally {
      vi.useRealTimers();
    }
  });

  it("F-736: moves a window from a disconnected display onto the nearest one", async () => {
    const saved = { x: -3200, y: 180, width: 1050, height: 660 };
    writeFileSync(join(dataDir, "window-bounds.json"), JSON.stringify(saved));
    const window = await startWith("darwin", []);
    expect(window.bounds).toEqual({ ...saved, x: -1280, y: 90 });
  });

  it("F-736: fits a window into a work area that shrank", async () => {
    const saved = { x: 0, y: 0, width: 1800, height: 1100 };
    writeFileSync(join(dataDir, "window-bounds.json"), JSON.stringify(saved));
    const window = await startWith("darwin", []);
    expect(window.bounds).toEqual({ x: 0, y: 24, width: 1440, height: 840 });
  });
});

describe("#4755: the Dock icon once the last window has closed", () => {
  /** This Mac has nothing to keep going: its app works with another computer. */
  const elsewhere = () =>
    recorded.store!.update((state) => ({
      ...state,
      connection: {
        ...state.connection,
        otherComputer: { current: true, name: "Office", host: "office.test", here: "this Mac" },
      },
    }));

  it("#4760: on a Mac closing the window never quits, also with nothing to keep going there", async () => {
    const window = await startWith("darwin", []);
    elsewhere();
    await vi.waitFor(() => expect(recorded.tray).toBeNull());
    window.close();
    expect(recorded.quits).toBe(0);
    expect(recorded.dockVisible).toBe(true);
    emit("activate", {}, false);
    expect(recorded.windows).toHaveLength(1);
    expect(window.visible).toBe(true);
  });

  it.each(["win32", "linux"] as const)("#4760: on %s closing the last window quits", async (os) => {
    const window = await startWith(os, []);
    close(window);
    emit("window-all-closed");
    expect(recorded.quits).toBe(1);
  });

  it("#4760: with the window closed, Quit stops the engine and leaves nothing in the menu bar", async () => {
    const window = await startWith("darwin", []);
    expect(recorded.tray).not.toBeNull();
    window.close();
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(recorded.runtimeUse).toContain("engine.stop");
    expect(recorded.tray).toBeNull();
    emit("activate", {}, false);
    expect(recorded.windows).toHaveLength(1);
  });

  it.each([
    ["stays with its Dock icon", true, 0],
    ["quits when opened at login and never since", false, 1],
  ] as const)(
    "#4760: once a session using this Mac ends with no window and nothing else to do, the app %s",
    async (_what, dock, quits) => {
      const make = vi.spyOn(await import("../src/main/menu-bar-item.ts"), "createMenuBarItem");
      const window = await startWith("darwin", []);
      const item = make.mock.results[0]!.value;
      make.mockRestore();
      elsewhere();
      item.activity({ kind: "watching", name: "Desk", stop() {} });
      close(window);
      emit("window-all-closed");
      recorded.dockVisible = dock;
      item.activity(null);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(recorded.quits).toBe(quits);
    },
  );

  it("#4755: closing the window leaves Clawtrate in the Dock, and a press on its icon opens the window again", async () => {
    const window = await startWith("darwin", []);
    close(window);
    emit("window-all-closed");
    expect(recorded.quits).toBe(0);
    expect(recorded.dockVisible).toBe(true);
    emit("activate", {}, false);
    expect(recorded.windows).toHaveLength(2);
    expect(recorded.dockVisible).toBe(true);
  });

  it("#4755: after a start at login the Dock icon comes with the first window and stays once it closes", async () => {
    const first = await startWith("darwin", []);
    close(first);
    emit("window-all-closed");
    recorded.dockVisible = false;
    emit("activate", {}, false);
    expect(recorded.dockVisible).toBe(true);
    close(recorded.windows.at(-1)!);
    emit("window-all-closed");
    expect(recorded.dockVisible).toBe(true);
    expect(recorded.quits).toBe(0);
  });
});

describe("#4760: the window the person closes on a Mac is put away", () => {
  /** A Mac app started, its window shown. */
  async function shown() {
    const window = await startWith("darwin", []);
    await window.listeners.get("ready-to-show")!();
    return window;
  }

  it("#7243: a covered chat stays followed unseen when the Mac window comes back", async () => {
    const away = vi.fn();
    recorded.session = { apply: async () => undefined, openTasks: () => new Set(), away };
    const window = await shown();
    const page = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    const { origin } = (await recorded.handlers.get("clawtrate:hello")!(page)) as {
      origin: string;
    };
    const onScreen = recorded.handlers.get("clawtrate:chat-on-screen")!;
    onScreen(page, null);
    await recorded.handlers.get("clawtrate:command")!(
      page,
      { type: "openSession", key: "plan" },
      origin,
    );
    expect(away).toHaveBeenLastCalledWith(true);
    onScreen(page, "plan");
    expect(away).toHaveBeenLastCalledWith(false);
    onScreen(page, null);
    expect(away).toHaveBeenLastCalledWith(true);
    window.close();
    emit("activate", {}, false);
    expect(away).toHaveBeenLastCalledWith(true);
    onScreen(page, "plan");
    expect(away).toHaveBeenLastCalledWith(false);
  });

  it("#4760: closing keeps the same window, and the Dock icon, a second launch and a link bring it back; a minimized one stays in the Dock", async () => {
    const window = await shown();
    for (const back of [
      () => emit("activate", {}, false),
      () => emit("second-instance", {}, [MAC_APP], "/"),
      () => emit("open-url", { preventDefault() {} }, link("Back")),
    ]) {
      window.close();
      expect(window.closed).toBe(false);
      expect(window.visible).toBe(false);
      back();
      expect(window.visible).toBe(true);
    }
    expect(recorded.windows).toHaveLength(1);
    expect(recorded.quits).toBe(0);
    window.minimized = true;
    recorded.calls.length = 0;
    emit("activate", {}, true);
    expect(recorded.calls).toEqual([]);
  });

  it("#4760: a window in full screen leaves it first, and is hidden once it has", async () => {
    const window = await shown();
    window.fullScreen = true;
    recorded.calls.length = 0;
    window.close();
    expect(recorded.calls).toEqual(["full screen false"]);
    window.listeners.get("leave-full-screen")!();
    expect(recorded.calls).toEqual(["full screen false", "hide"]);
  });

  it("#4760: nobody reads a window put away, so a reply notifies, also while it leaves full screen", async () => {
    const start = vi.spyOn(await import("../src/main/notifications.ts"), "startNotifications");
    const window = await shown();
    const { focused } = start.mock.calls[0]![0];
    start.mockRestore();
    window.focused = true;
    expect(focused()).toBe(true);
    window.fullScreen = true;
    window.close();
    expect(focused()).toBe(false);
    emit("activate", {}, false);
    expect(focused()).toBe(true);
  });

  it.each(["Settings…", "New Task"])(
    "#7393: choosing %s restores the same window before sending the command once",
    async (label) => {
      const window = await shown();
      const item = recorded.menu
        .flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []))
        .find((entry) => entry.label === label)!;
      const click = item.click as () => void;
      window.minimized = true;
      recorded.calls.length = 0;
      click();
      expect(recorded.calls).toEqual([
        "restore",
        "show",
        "focus",
        "send clawtrate:shortcut with data",
      ]);
      window.minimized = false;
      window.close();
      recorded.calls.length = 0;
      click();
      expect(recorded.calls).toEqual(["show", "focus", "send clawtrate:shortcut with data"]);
      expect(recorded.windows).toHaveLength(1);
      close(window);
      expect(item.enabled).toBe(false);
      emit("activate", {}, false);
      expect(item.enabled).toBe(true);
    },
  );

  it("#4760: the menu's keys reach the window shown, never one put away, and again once macOS shows it by its own menus", async () => {
    const window = await shown();
    const newTask = recorded.menu
      .flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []))
      .find((item) => item.label === "New Task")!.click as (...args: unknown[]) => void;
    recorded.calls.length = 0;
    newTask();
    expect(recorded.calls).toEqual(["send clawtrate:shortcut with data"]);
    window.close();
    recorded.calls.length = 0;
    newTask(undefined, undefined, { triggeredByAccelerator: true });
    expect(recorded.calls).toEqual([]);
    // The Window menu or the Dock icon's menu shows it, with no word to the app first.
    window.show();
    recorded.calls.length = 0;
    newTask();
    expect(recorded.calls).toEqual(["send clawtrate:shortcut with data"]);
  });

  it("#4760: an update that installs with the window put away opens none after it, and closes it", async () => {
    const window = await shown();
    window.close();
    emit("before-quit-for-update");
    expect(readFileSync(join(dataDir, "closed-for-update"), "utf8")).toMatch(/^closed \d+ dock$/);
    window.close();
    expect(window.closed).toBe(true);
  });

  it("#7266: after an update the Dock counts a new request before any window opens", async () => {
    // Only the packaged app starts closed. Keep the test's engine, paths and Electron doubles.
    const { resolveSetupLaunch } = await import("../src/setup/sandbox.ts");
    vi.mocked(resolveSetupLaunch).mockReturnValueOnce({ kind: "production" });
    recorded.chromiumSwitches.push("use-mock-keychain");
    const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: join(dataDir, "Contents", "Resources"),
    });
    onTestFinished(() => {
      if (resources) Object.defineProperty(process, "resourcesPath", resources);
      else Reflect.deleteProperty(process, "resourcesPath");
    });
    writeFileSync(join(dataDir, "closed-for-update"), `closed ${Date.now()} dock`);
    await startUp("darwin", true);
    expect(recorded.windows).toHaveLength(0);
    const stamp = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
    recorded.store!.update((state) => ({
      ...state,
      connection: { ...state.connection, ...stamp, status: "connected", canOperate: true },
      discovery: { ...state.discovery, tasksRead: stamp },
      tasksByBot: { a: [{ key: "one", botId: "a", status: "waiting" } as Task] },
    }));
    await vi.waitFor(() => expect(recorded.badges).toEqual([1]));
    expect(recorded.windows).toHaveLength(0);
  });

  it("#7266: once a page has gone with its window, the app keeps the Dock's number, and a new window takes it over", async () => {
    const window = await shown();
    const badge = recorded.handlers.get("clawtrate:badge")!;
    badge({ sender: window.webContents }, 0);
    const stamp = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
    const waiting = (...keys: string[]) =>
      recorded.store!.update((state) => ({
        ...state,
        connection: { ...state.connection, ...stamp, status: "connected", canOperate: true },
        discovery: { ...state.discovery, tasksRead: stamp },
        tasksByBot: { a: keys.map((key) => ({ key, status: "waiting" }) as Task) },
      }));
    waiting("one");
    await vi.waitFor(() => expect(recorded.store!.get().tasksByBot.a).toHaveLength(1));
    expect(recorded.badges).toEqual([0]);
    window.webContents.crashed = true;
    window.close();
    expect(window.closed).toBe(true);
    expect(recorded.badges).toEqual([0, 1]);
    badge({ sender: window.webContents }, 0);
    waiting("one", "two");
    await vi.waitFor(() => expect(recorded.badges).toEqual([0, 1, 2]));
    emit("activate", {}, false);
    badge({ sender: recorded.windows[1]!.webContents }, 2);
    expect(recorded.badges).toEqual([0, 1, 2, 2]);
  });

  it("#5137: a restart to update with the window open brings the window back", async () => {
    const window = await shown();
    emit("before-quit-for-update");
    window.close();
    expect(window.closed).toBe(true);
    // Electron says it a second time, after the window has closed.
    emit("before-quit-for-update");
    expect(existsSync(join(dataDir, "closed-for-update"))).toBe(false);
  });

  it("#4760: Quit with the window put away quits, and closes it", async () => {
    const window = await shown();
    window.close();
    quit();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(recorded.runtimeUse).toContain("engine.stop");
    window.close();
    expect(window.closed).toBe(true);
  });

  it("#4760: as the Mac shuts down, closing the window closes it", async () => {
    const window = await shown();
    emit("shutdown");
    window.close();
    expect(window.closed).toBe(true);
  });

  it("#4760: a page that has gone closes its window: put away, or as the person closes it, and the Dock opens a new one", async () => {
    const away = await shown();
    away.close();
    away.webContents.crashed = true;
    away.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(away.closed).toBe(true);
    emit("activate", {}, false);
    expect(recorded.windows).toHaveLength(2);
    const next = recorded.windows[1]!;
    next.webContents.crashed = true;
    next.close();
    expect(next.closed).toBe(true);
    expect(recorded.quits).toBe(0);
  });

  it.each(["win32", "linux"] as const)(
    "#4760: on %s closing the window closes it, and the app quits",
    async (os) => {
      const window = await startWith(os, []);
      window.close();
      expect(window.closed).toBe(true);
      expect(recorded.quits).toBe(1);
    },
  );
});

describe("Clawtrate links and the window once the app quits", () => {
  it("F-248: with no quit begun, a link or a second launch brings the window forward, and the Dock reopens a closed one", async () => {
    const window = await startWith("darwin", []);
    recorded.calls.length = 0;
    askForWindow();
    expect(recorded.calls).toEqual([
      ...["send clawtrate:link", "show", "focus"],
      ...["show", "focus"],
      ...["send clawtrate:link", "show", "focus"],
    ]);
    expect(fromPage(window)).toEqual(valid(2, "Later"));
    close(window);
    emit("activate", {}, false);
    expect(recorded.windows).toHaveLength(2);
    expect(recorded.quits).toBe(0);
  });

  it("F-248: while the quit waits for the engine, no link, second launch or Dock click opens or raises a window, and the quit then goes ahead", async () => {
    let end!: () => void;
    recorded.engineStop = new Promise<void>((resolve) => (end = resolve));
    const window = await startWith("darwin", []);
    recorded.calls.length = 0;
    recorded.runtimeUse.length = 0;
    expect(quit(), "the first quit waits").toBe(true);
    askForWindow();
    expect(recorded.calls, "the window open").toEqual([]);
    expect(fromPage(window), "no link waits for it").toBeNull();
    close(window);
    askForWindow();
    expect(recorded.calls, "the window closed").toEqual([]);
    expect(recorded.windows).toHaveLength(1);
    await vi.waitFor(() => expect(recorded.runtimeUse).toContain("engine.stop"));
    expect(recorded.quits).toBe(0);
    end();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
    expect(quit(), "then it goes ahead").toBe(false);
    askForWindow();
    expect(recorded.calls).toEqual([]);
    expect(recorded.windows).toHaveLength(1);
  });

  it("#1125: a window opened just before the quit, and not painted yet, stays hidden while the quit waits", async () => {
    let end!: () => void;
    recorded.engineStop = new Promise<void>((resolve) => (end = resolve));
    close(await startWith("darwin", []));
    emit("open-url", { preventDefault() {} }, link("Late"));
    const reopened = recorded.windows[1]!;
    expect(quit(), "the quit waits").toBe(true);
    await reopened.listeners.get("ready-to-show")!();
    expect(reopened.visible).toBe(false);
    end();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
  });

  it("#1125: a start that ends while the quit waits shows no window", async () => {
    let started!: () => void;
    recorded.engineReady = new Promise<void>((resolve) => (started = resolve));
    let end!: () => void;
    recorded.engineStop = new Promise<void>((resolve) => (end = resolve));
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    recorded.packaged = true;
    await import("../src/main/index.ts");
    await vi.waitFor(() => expect(recorded.windows).toHaveLength(1));
    const own = recorded.windows[0]!;
    void own.listeners.get("ready-to-show")!();
    expect(quit(), "the quit waits").toBe(true);
    started();
    await vi.waitFor(() => expect(recorded.runtimeUse).toContain("engine.stop"));
    // Past the last step of a start.
    for (let turn = 0; turn < 20; turn += 1) await new Promise((next) => setTimeout(next, 5));
    expect(recorded.windows.map((window) => window.visible)).toEqual([false]);
    end();
    await vi.waitFor(() => expect(recorded.quits).toBe(1));
  });
});

describe("#9494: the menu bar icon macOS may never finish", () => {
  /**
   * A person's own start on macOS 26, and what it gives the thread beside its icon. `before` is what
   * happens before the icon is due, and `meanwhile` while the engine is asked what its bots do.
   */
  async function ownStart({
    before,
    meanwhile,
    system = "26.6.2",
    atLogin = false,
  }: {
    before?: () => unknown;
    meanwhile?: () => unknown;
    system?: string;
    atLogin?: boolean;
  } = {}) {
    const { resolveSetupLaunch } = await import("../src/setup/sandbox.ts");
    vi.mocked(resolveSetupLaunch).mockReturnValueOnce({ kind: "production" });
    recorded.chromiumSwitches.push("use-mock-keychain");
    for (const [name, value] of [
      ["resourcesPath", join(dataDir, "Contents", "Resources")],
      ["getSystemVersion", () => system],
    ] as const) {
      const own = Object.getOwnPropertyDescriptor(process, name);
      Object.defineProperty(process, name, { configurable: true, value });
      onTestFinished(() => {
        if (own) Object.defineProperty(process, name, own);
        else Reflect.deleteProperty(process, name);
      });
    }
    const { app } = await import("electron");
    Object.assign(app, {
      getLoginItemSettings: () => ({ status: "enabled", wasOpenedAtLogin: atLogin }),
    });
    recorded.tasksRead = true;
    const read = vi.spyOn(await import("../src/main/menu-bar.ts"), "caughtUp");
    if (meanwhile) read.mockImplementation(async () => (await meanwhile(), true));
    const watch = await import("../src/main/icon-watch.ts");
    const { makeIcon } = watch;
    const icons = vi.spyOn(watch, "makeIcon").mockImplementation((...icon) => {
      atIcon = pauses();
      makeIcon(...icon);
    });
    // The one wait for the icon is over when the test says so.
    let due: (() => void) | undefined;
    const wait = globalThis.setTimeout;
    const waits = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number, ...rest: []) =>
        ms === watch.ICON_LATER_MS ? wait(() => (due = run), 0) : wait(run, ms, ...rest)) as never);
    onTestFinished(() => {
      icons.mockRestore();
      read.mockRestore();
      waits.mockRestore();
    });
    atIcon = [];
    await startUp("darwin", true);
    await turns();
    await before?.();
    await turns();
    early = { icons: recorded.trayCreated, asked: pauses() };
    due?.();
    await turns();
    return icons.mock.calls[0]?.[1];
  }
  const turns = async () => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise((next) => setImmediate(next));
    await new Promise((next) => setTimeout(next, 30));
  };
  /** The icons there, and what the engine was told, right before the icon was due. */
  let early: { icons: number; asked: string[] };
  /** What the engine was told by the time the icon was asked for. */
  let atIcon: string[];
  const pauses = () => recorded.runtimeUse.filter((use) => use.startsWith("engine.pauseRuns"));
  const mark = () => join(dataDir, "icon-stood");

  it("#9494: a person's start is watched while it makes the icon, and its bots go on after it", async () => {
    expect(await ownStart()).toEqual({
      app: dataDir,
      mark: mark(),
      closed: false,
    });
    expect(recorded.trayCreated).toBe(1);
    expect(atIcon).toEqual(["engine.pauseRuns true"]);
    expect(pauses()).toEqual(["engine.pauseRuns true", "engine.pauseRuns false"]);
  });

  it("#9494: until its icon is made a start holds new runs, whatever the engine says meanwhile, and the page has its chats", async () => {
    let hello: Promise<{ state: ClawtrateState }>;
    await ownStart({
      before: () => {
        recorded.store!.update((state) => ({ ...state, tasksByBot: { a: [] } }));
        const sender = recorded.windows[0]!.webContents;
        hello = recorded.handlers.get("clawtrate:hello")!({ sender }) as typeof hello;
      },
    });
    expect(early).toEqual({ icons: 0, asked: ["engine.pauseRuns true"] });
    expect((await hello!).state.tasksByBot).toEqual({ a: [] });
    expect(recorded.trayCreated).toBe(1);
    expect(pauses()).toEqual(["engine.pauseRuns true", "engine.pauseRuns false"]);
  });

  it("#9494: with a bot at work already a start holds none, and its icon still comes later", async () => {
    recorded.tasks = { a: [{ key: "one", botId: "a", status: "running" } as Task] };
    expect(await ownStart()).toBeNull();
    expect(early).toEqual({
      icons: 0,
      asked: ["engine.pauseRuns true", "engine.pauseRuns false"],
    });
    expect(recorded.trayCreated).toBe(1);
  });

  it("#9494: before macOS 26 the icon comes with the start, and holds no bot", async () => {
    await ownStart({ system: "15.7.7" });
    expect(early).toEqual({ icons: 1, asked: [] });
    expect([recorded.trayCreated, pauses()]).toEqual([1, []]);
  });

  it("#9494: a start at login that nobody opens gets its icon, also with no word from the engine", async () => {
    const silent = () => Promise.reject(new Error("The engine is gone."));
    expect(await ownStart({ atLogin: true, meanwhile: silent })).toBeNull();
    expect(early.icons).toBe(0);
    expect([recorded.windows.length, recorded.dockVisible]).toEqual([0, false]);
    expect([recorded.trayCreated, recorded.quits]).toEqual([1, 0]);
    expect(pauses()).toEqual(["engine.pauseRuns true", "engine.pauseRuns false"]);
  });

  it("#9494: a window closed before the icon is put away, the Dock brings it back, and a start ended then comes back closed", async () => {
    const watch = await ownStart({
      before: () => {
        recorded.windows[0]!.close();
        emit("window-all-closed");
      },
    });
    const [window] = recorded.windows as [FakeWindow];
    expect([window.closed, window.visible, recorded.quits]).toEqual([false, false, 0]);
    expect([recorded.dockVisible, recorded.trayCreated]).toEqual([true, 1]);
    expect(watch).toEqual({ app: dataDir, mark: mark(), closed: true });
    emit("activate", {}, false);
    expect([window.visible, recorded.windows.length]).toEqual([true, 1]);
  });

  it.each([
    ["a quit", "before", () => quit()],
    ["a quit", "meanwhile", () => quit()],
    ["an update's restart", "before", () => emit("before-quit-for-update")],
    ["an update's restart", "meanwhile", () => emit("before-quit-for-update")],
  ])("#9494: %s %s brings no icon, and lets no bot start", async (_what, when, ends) => {
    await ownStart({ [when]: ends });
    expect(recorded.trayCreated).toBe(0);
    expect(pauses()).toEqual(["engine.pauseRuns true"]);
  });

  it("#9494: a bot that takes the Mac before the icon is due shows Stop at once, and the usual icon still comes", async () => {
    const make = vi.spyOn(await import("../src/main/menu-bar-item.ts"), "createMenuBarItem");
    onTestFinished(() => make.mockRestore());
    let shown: (string | undefined)[] = [];
    await ownStart({
      before: () => {
        const item = make.mock.results[0]!.value;
        item.activity({ kind: "bot", name: "Otto", stop: vi.fn() });
        shown = recorded.tray!.map(({ label }) => label);
        item.activity(null);
        expect(recorded.tray).toBeNull();
      },
    });
    expect(shown).toContain("Stop computer use");
    expect(recorded.tray!.map(({ label }) => label)).toContain("Open Clawtrate");
  });

  it("#9494: a quit or an update's restart called off before the icon leaves new runs held until it is there", async () => {
    const info = await import("../src/main/update/build-info.ts");
    const updating = vi.spyOn(info, "startDesktopUpdates");
    onTestFinished(() => updating.mockRestore());
    recorded.ask.mockReturnValue(1);
    const watch = await ownStart({
      before: async () => {
        const { webContents } = recorded.windows[0]!;
        const sender = { sender: webContents, senderFrame: webContents.mainFrame };
        const unsent = recorded.handlers.get("clawtrate:unsent")!;
        unsent(sender, true, ["engine:none|agent:a:main"]);
        expect(quit()).toBe(true);
        expect(recorded.ask).toHaveBeenCalledOnce();
        const { pauseRuns } = updating.mock.calls[0]![0];
        await pauseRuns!(true);
        await pauseRuns!(false);
      },
    });
    expect(early).toEqual({ icons: 0, asked: ["engine.pauseRuns true", "engine.pauseRuns true"] });
    expect(watch).toMatchObject({ app: dataDir });
    expect([recorded.trayCreated, pauses().slice(2)]).toEqual([1, ["engine.pauseRuns false"]]);
    // From then on a quit called off lets them go itself.
    expect(quit()).toBe(true);
    expect(pauses().slice(3)).toEqual(["engine.pauseRuns false"]);
  });

  it("#9494: a bot that used the Mac and ended before the icon, after a login nobody opened, leaves no Dock icon", async () => {
    const make = vi.spyOn(await import("../src/main/menu-bar-item.ts"), "createMenuBarItem");
    onTestFinished(() => make.mockRestore());
    let dock: boolean | undefined;
    await ownStart({
      atLogin: true,
      before: async () => {
        const item = make.mock.results[0]!.value;
        item.activity({ kind: "bot", name: "Otto", stop: vi.fn() });
        item.activity(null);
        await turns();
        dock = recorded.dockVisible;
      },
    });
    expect([dock, recorded.dockVisible, recorded.quits]).toEqual([false, false, 0]);
    expect(recorded.trayCreated).toBe(2);
    expect(recorded.tray!.map(({ label }) => label)).toContain("Open Clawtrate");
  });

  it("#9494: no bot starts again when the person logs out before the icon", async () => {
    await ownStart({ meanwhile: () => emit("shutdown") });
    expect(pauses()).toEqual(["engine.pauseRuns true"]);
  });

  it("#9494: opened again, Clawtrate has its window and Dock icon and no menu bar icon, but Stop while a bot uses the Mac", async () => {
    writeFileSync(mark(), `stood ${Date.now()}`);
    const make = vi.spyOn(await import("../src/main/menu-bar-item.ts"), "createMenuBarItem");
    onTestFinished(() => make.mockRestore());
    expect(await ownStart()).toBeNull();
    expect(recorded.windows).toHaveLength(1);
    expect(recorded.dockVisible).toBe(true);
    expect(recorded.trayCreated).toBe(0);
    expect(pauses()).toEqual([]);
    const item = make.mock.results[0]!.value;
    item.activity({ kind: "bot", name: "Otto", stop: vi.fn() });
    expect(recorded.tray?.[1]?.label).toBe("Stop computer use");
    item.activity(null);
    expect(recorded.tray).toBeNull();
  });

  it("#9494: opened again after a start with no window, Clawtrate stays in the Dock with none", async () => {
    writeFileSync(mark(), `stood ${Date.now()} closed`);
    await ownStart();
    expect(recorded.windows).toHaveLength(0);
    expect(recorded.dockVisible).toBe(true);
  });
});
