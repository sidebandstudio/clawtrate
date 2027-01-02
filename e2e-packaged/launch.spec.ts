// The packaged app launches, shows its window connected to its own engine, which runs in a process
// of its own, and makes a bot and a task there.
import type { DesktopUpdates } from "../packages/core/src/desktop-updates.ts";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { CHAT_LINK_SCHEME } from "../packages/core/src/chat-link.ts";
import { chromium, expect, test, type Browser, type Page, type Request } from "@playwright/test";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { gatedSpawn, processIdentity } from "../e2e/processes.ts";
import { appScripts, appsProblem, holdsLiteral } from "../apps/desktop/packaging/app-scripts.ts";
import { PUSH_SENDER_URL } from "../apps/desktop/packaging/beta-files.ts";
import { fuseMismatches } from "../apps/desktop/packaging/fuse-check.ts";
import { checkUniversal } from "../apps/desktop/packaging/mac-slices.ts";
import { macSigningRequested, windowsSigningRequested } from "../apps/desktop/packaging/signing.ts";
import { APP_ID } from "../apps/desktop/src/main/identity.ts";
import { applicationMenu, type MenuShortcut } from "../apps/desktop/src/main/application-menu.ts";
import { SLOW_START_MS } from "../apps/desktop/src/main/starting-window.ts";
import { recordSuccessor } from "../e2e/run-record.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { HANDED_OVER, twoPagePdf } from "../e2e-engine/handed.ts";
import { appsAskedOff } from "../packages/engine/src/apps/on.ts";
import { CALLS } from "../packages/engine/src/calls/on.ts";
import { RECORD as ENGINE_RECORD } from "../packages/engine/src/record-copy.ts";
import { ATTEMPT_FILE, CLOSED_MS } from "../packages/engine/src/record-switch.ts";
import { migrateTo, SCHEMA_VERSION } from "../packages/engine/src/schema.ts";
import { BUSY_MS, longestWait } from "./busy-frame.ts";
import { checkCall, checkNoCall } from "./call.ts";
import { checkDictate, checkKeptDictate } from "./dictate.ts";
import { debuggingPort, ownWindow } from "./desktop-driver.ts";
import { firstTask } from "./first-task.ts";
import { computerLinkIdle } from "./first-run/computer.ts";
import { hostCheck, hostCheckProblem, type Answer } from "./computer-host.ts";
import { quitWithin } from "./quit.ts";
import { runsEnded } from "./runs-ended.ts";
import { dictionaryRequests, requestsSoFar } from "./net-log.ts";
import {
  CHECKOUT,
  launchArgs,
  launchPlace,
  packagedExecutable,
  processesUsing,
} from "./global-setup.ts";
import {
  askToClose,
  integrityLevels,
  mainWindowTitle,
  openQuestion,
  taskbarOverlayDescription,
  windowsProcesses,
} from "./windows.ts";
import {
  confinement,
  DESKTOP_ENTRY,
  desktopEntry,
  INSTALLED_APP,
  installedEntry,
  processTree,
  shownWindows,
  stillRunning,
  type TreeProcess,
} from "./linux.ts";
import { exitOf, overlayEvidence, reportedExit, type OverlayStep } from "./overlay-diagnostics.ts";

const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;
const APP = process.env.CLAWTRATE_PACKAGED_APP!;
const USER_DATA = process.env.CLAWTRATE_PACKAGED_USER_DATA!;
const APP_PID = Number(process.env.CLAWTRATE_PACKAGED_PID);
const SANDBOX = process.env.CLAWTRATE_PACKAGED_SANDBOX!;
const RECORD = process.env.CLAWTRATE_PACKAGED_RECORD ?? "";
/** Where the runner writes the first app's exit status once it has reaped it. */
const APP_EXIT = process.env.CLAWTRATE_PACKAGED_EXIT ?? "";
const WINDOWS = process.platform === "win32";
const LINUX = process.platform === "linux";

/** How long one press or one typed word in a copy's window may take. */
const STEP_MS = 15_000;

type Hello = { state: ClawtrateState };
/** A window's own state, as its page has it from the main process: the run's app's by default. */
const hello = (on: Page = page) =>
  on.evaluate(() =>
    (window as unknown as { clawtrateHost: { hello(): Promise<Hello> } }).clawtrateHost.hello(),
  );

/**
 * Every Windows process, asked for again when the list timed out. The first list of a run starts
 * PowerShell and the provider it asks, which on a slow runner takes longer than the list's own
 * 5 seconds; the next is quicker (#1209). Any other error, and a third timeout, is thrown.
 */
function windowsProcessesAgain(): ReturnType<typeof windowsProcesses> {
  for (let tries = 1; ; tries += 1) {
    try {
      return windowsProcesses();
    } catch (error) {
      if (tries === 3 || (error as NodeJS.ErrnoException).code !== "ETIMEDOUT") throw error;
    }
  }
}

/** The app's archive: inside the bundle on macOS, in `resources` beside the executable elsewhere. */
const archive = () =>
  join(
    realpathSync(APP),
    process.platform === "darwin" ? "Contents/Resources/app.asar" : "resources/app.asar",
  );

/** The app's direct children, as the system reports them: PID and full command line. */
function helpers(parent = APP_PID): { pid: number; command: string }[] {
  if (WINDOWS) return windowsProcessesAgain().filter(({ ppid }) => ppid === parent);
  const out = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8" });
  return out.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match && Number(match[2]) === parent
      ? [{ pid: Number(match[1]), command: match[3]! }]
      : [];
  });
}

/**
 * The kernel's answer to whether a process is confined by a sandbox:
 * `sandbox_check(pid, NULL, 0)` from libSystem returns 1 for a process that
 * has entered a Seatbelt profile and 0 for one that has not. Node has no way
 * to call it, so Apple's Python (part of the command line tools that git on
 * macOS already needs) calls it through ctypes.
 */
function kernelSaysSandboxed(pid: number): number {
  const script = [
    "import ctypes, sys",
    "lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib')",
    "lib.sandbox_check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]",
    "print(lib.sandbox_check(int(sys.argv[1]), None, 0))",
  ].join("\n");
  return Number(
    execFileSync("/usr/bin/python3", ["-I", "-c", script, String(pid)], {
      encoding: "utf8",
    }).trim(),
  );
}

let browser: Browser;
let page: Page;

// No retries: the relaunch test quits the app global setup started, which a
// retry's beforeAll would connect to again. A failed run is rerun whole.
test.describe.configure({ mode: "serial", retries: 0 });

test.beforeAll(async () => {
  browser = await chromium.connectOverCDP(process.env.CLAWTRATE_PACKAGED_CDP!);
  page = await ownWindow(browser, () => reportedExit(APP_EXIT));
});

test.afterAll(async () => {
  // Disconnects; the teardown quits the app.
  await browser?.close();
});

/** The taskbar overlay check's report, kept at its failure, or here if it timed out before its catch. */
const overlay = overlayEvidence(APP_EXIT);
test.afterEach(() => overlay.after(test.info()));

test("opens its window from the packaged app, connected to its own engine", async () => {
  expect(USER_DATA).toBe(realpathSync.native(USER_DATA));
  // The renderer is the one inside the app's archive, not the source tree.
  const bundled = decodeURI(pathToFileURL(join(archive(), "out/renderer/index.html")).href);
  expect(decodeURI(page.url())).toBe(bundled);
  await expect(page).toHaveTitle("Clawtrate");
  // The engine listens on this computer only, and the window is on it from the start: no connect
  // screen. Its process is the app's own, apart from the window's.
  await expect(page.getByTestId("bot-list")).toBeVisible({ timeout: 30_000 });
  const { connection } = (await hello()).state;
  expect(connection.status).toBe("connected");
  expect(connection.gatewayUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
  // #2880: an installed Windows app's engine has no computer host. Asked to stop computer use in a
  // task that doesn't exist, which changes nothing, it refuses the call as unknown. The page reads
  // the engine's devices before and after, so the refusal is the engine's own (computer-host.ts).
  if (WINDOWS) {
    expect(connection.scopes).toContain("manage");
    const { gatewayId, target } = connection;
    const answers = await page.evaluate(
      (commands) =>
        Promise.all(
          commands.map((command) =>
            (
              window as unknown as { clawtrateHost: { send(command: object): Promise<unknown> } }
            ).clawtrateHost
              .send(command)
              .then(
                (value): Answer => ({ value }),
                (error: unknown) => ({ refused: String((error as Error).message ?? error) }),
              ),
          ),
        ),
      hostCheck({ gatewayId, target }),
    );
    expect(hostCheckProblem(answers), "the engine has no computer host").toBeNull();
  }
  const listens = await new Promise<boolean>((resolve) => {
    const socket = new WebSocket(connection.gatewayUrl!);
    socket.onopen = () => {
      socket.close();
      resolve(true);
    };
    socket.onerror = () => resolve(false);
  });
  expect(listens, "the engine listens").toBe(true);
  expect(
    helpers().filter(({ command }) =>
      /\s--utility-sub-type=node\.mojom\.NodeService(\s|$)/.test(command),
    ),
    "the engine's process, a utility process of the app's",
  ).toHaveLength(1);
  // This checks the packaged build capability before a verified offer exists.
  const updates = await page.evaluate(() =>
    (
      window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
    ).clawtrateHost.desktopUpdates.get(),
  );
  // The signing variables that configured the build, as in apps/desktop/packaging/update-defines.ts.
  const signed = WINDOWS ? windowsSigningRequested(process.env) : macSigningRequested(process.env);
  expect(updates).toMatchObject({
    install: {
      kind: "unavailable-in-this-build",
      // An unsigned Windows build installs what its signed feed names; a signed one waits on #308.
      // A Linux app installs no update itself (build-info.ts).
      reason: LINUX
        ? "no-installer-path"
        : WINDOWS
          ? signed
            ? "windows-install-pending-trial"
            : "no-verified-download"
          : signed
            ? "no-verified-download"
            : "build-not-signed",
    },
    lastAttempt: null,
  });
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
      ).clawtrateHost.desktopUpdates.restart("absent", 0),
    ),
  ).toMatchObject({ outcome: "stale", snapshot: { lastAttempt: null } });
  // A packaged app does not look for the development gateway.
  await expect(page.getByRole("button", { name: "Use the development gateway" })).toHaveCount(0);

  // No Node in the page, only the preload's narrow bridge, and the page's policy is in force.
  const page_ = await page.evaluate(() => ({
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    host: Object.keys((window as unknown as { clawtrateHost: object }).clawtrateHost).sort(),
    csp:
      document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content") ?? "",
  }));
  expect(page_.require).toBe("undefined");
  expect(page_.process).toBe("undefined");
  // The whole bridge: `attach` hands a
  // file's bytes to the main process for a later message, `save` hands it the bytes of a file
  // the Work pane holds to save where the person chooses, `saveWorkFile` names a file in a bot's
  // folder, by its task or bot and its path, with the engine it was opened on: the main process
  // checks those again, reads the file from that engine alone and asks the person where to save it,
  // so the page gives no bytes and no place to write, `openPicture` hands it a PNG the
  // page drew of a picture to open in the default app, `pasteSetupLink` reads a setup link or work invitation and
  // nothing else from the clipboard, `chooseFolder` has it show a folder picker and hands back
  // only the chosen path, `gatewayWelcomeSeen` records that the first launch after a gateway was
  // shown, `setBadge` gives it the number of
  // unread tasks for the dock badge, `storageWritten` says that the page changed what it keeps, and
  // nothing of what, `onChatLink` hears each Clawtrate link the main process
  // validated, never the raw link, `onConnectDevice` hears a request for a device code,
  // `onMenuShortcut` hears a menu choice, `onStatePatch` hears
  // what changed in the state since the last one sent, `onThermalState` reports the thermal state, `onLowPower` whether Low Power Mode is on,
  // `onDifferentiateColor` whether macOS asks for more than colour,
  // `zoomFactor` reads the page's zoom for the title row (titlebar.css), and
  // `notifications` keeps each bot's switch and hears the notification the person chose.
  // `onAppSetting` hears what a bot asks of the settings this page keeps, and answers it.
  // On Windows, `computerKeys` keeps F10 with the controlled computer, `windowMenu` asks
  // for the menu at a point, `onWindowMenuKey` hears F10 or Alt
  // alone and `onFullScreen` hears the window enter and leave full screen.
  // On a Mac and on Windows, `chatOnScreen` says which chat is on screen, by its id, or none, and
  // `setUnsent` says what the window holds that a quit would lose.
  // Only on a Mac, `haptic` asks for a tap on the trackpad, and `macPermissions` reads whether macOS
  // lets the app see and use the screen, and opens the page of each in System Settings.
  // `onRestartWarning` answers the menu with what a restart would lose (#8174). `draftCopy`, `draftsAre` and
  // `draftsChanged` read and write the second copy of unsent messages, and `onDraftCopyState` hears
  // whether it could be written (#6853). `draftPlace` keeps which chat and which part of a draft was
  // selected, for the start after an update (#8165). `copiedTheme` reads the theme in it for the first picture
  // (#6863). Anything else here is a regression.
  expect(page_.host).toEqual([
    "attach",
    ...(LINUX ? [] : ["chatOnScreen"]),
    "chooseFolder",
    "computerKeys",
    "copiedTheme",
    "desktopUpdates",
    "draftCopy",
    "draftPlace",
    "draftsAre",
    "draftsChanged",
    "gatewayWelcomeSeen",
    ...(process.platform === "darwin" ? ["haptic"] : []),
    "hello",
    "joinWork",
    "localWork",
    ...(process.platform === "darwin" ? ["macPermissions"] : []),
    "notifications",
    "onAppSetting",
    "onChatLink",
    "onConnectDevice",
    "onDifferentiateColor",
    "onDraftCopyState",
    "onFullScreen",
    "onLowPower",
    "onMenuShortcut",
    "onMenuUndo",
    ...(process.platform === "darwin" ? ["onRestartWarning"] : []),
    "onState",
    "onStatePatch",
    "onThermalState",
    "onWindowMenuKey",
    "openPage",
    "openPicture",
    ...(process.platform === "darwin" || WINDOWS ? ["openTailscaleApp"] : []),
    "openTailscaleCertificates",
    "pasteSetupLink",
    "platform",
    "save",
    "saveAppExport",
    "saveHanded",
    "saveHandedFiles",
    "saveWorkFile",
    "send",
    "setBackground",
    "setBadge",
    ...(process.platform === "linux" ? [] : ["setUnsent"]),
    "showPicture",
    "storageWritten",
    "undoInPage",
    "windowMenu",
    "zoomFactor",
  ]);
  expect(page_.csp).toContain("default-src 'self'");
  expect(page_.csp).toContain("script-src 'self'");
});

test("#5864: its page can hold a lock, so one window alone gives a message back", async () => {
  // Offered on a secure page only, which the app's own scheme has to be.
  expect(await page.evaluate(() => navigator.locks?.request("clawtrate.check", () => "held"))).toBe(
    "held",
  );
});

test("opens dark, with no theme chosen yet", async () => {
  // A fresh data folder holds no theme, so the window and the page are the dark default.
  const theme = await page.evaluate(() => ({
    stored: localStorage.getItem("clawtrate.theme"),
    attribute: document.documentElement.dataset.theme,
    scheme: getComputedStyle(document.documentElement).colorScheme,
    ground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
  }));
  expect(theme).toEqual({ stored: null, attribute: "dark", scheme: "dark", ground: "#101112" });
});

test("#4067: the packaged window reads its preloaded interface font once", async () => {
  const preload = page.locator('link[rel="preload"][as="font"]:not([crossorigin])');
  await expect(preload).toHaveCount(1);
  const href = await preload.evaluate((link: HTMLLinkElement) => link.href);
  expect(href).toMatch(/\/figtree-latin-wght-normal-[^/]+\.woff2$/);

  // The launch check attaches after navigation. Reload to count from the first request.
  const fonts: string[] = [];
  const read = (request: Request) => {
    if (request.url() === href) fonts.push(request.url());
  };
  page.on("request", read);
  try {
    await page.reload();
    await expect(page.getByTestId("bot-list")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(fonts).toEqual([href]);
  } finally {
    page.off("request", read);
  }
});

const send = (command: object, on: Page = page) =>
  on.evaluate(
    (sent) =>
      (
        window as unknown as { clawtrateHost: { send(command: object): Promise<unknown> } }
      ).clawtrateHost.send(sent),
    command,
  );

// The launch check runs the scripted agent. Make each bot over the window's own bridge.
async function createBot(name: string, on: Page = page) {
  const { gatewayId, target } = (await hello(on)).state.connection;
  const { botId } = (await send(
    {
      type: "createBot",
      name,
      avatar: null,
      account: null,
      provider: "codex",
      model: "gpt-5",
      effort: null,
      job: "Keeps the launch check company.",
      stamp: { gatewayId, target },
    },
    on,
  )) as { botId: string };
  return botId;
}

test("makes a bot, gets its reply and makes a task on its engine, from its window", async () => {
  const botId = await createBot("Juniper");
  const bot = page.getByTestId("bot-list").getByRole("button", { name: /^Juniper(,|$)/ });
  await expect(bot).toBeVisible({ timeout: 20_000 });
  // A whole turn: a message typed into its main task, and the scripted agent's reply.
  await bot.click();
  const transcript = page.getByTestId("transcript");
  await expect(
    transcript.getByRole("heading", {
      level: 2,
      name: /^(Send a message to start|Nothing here yet)$/,
    }),
  ).toBeVisible({ timeout: 20_000 });
  const composer = page.getByTestId("composer-input");
  await composer.fill("Say hello");
  await composer.press("Enter");
  await expect(transcript.getByText("Hello from the scripted bot.", { exact: true })).toHaveCount(
    1,
    { timeout: 30_000 },
  );
  // And a task, as the New menu makes one.
  const { key } = (await send({ type: "newTask", botId, label: "Launch check" })) as {
    key: string;
  };
  await expect
    .poll(async () => (await hello()).state.tasksByBot[botId]?.map((task) => task.key) ?? [])
    .toContain(key);
});

test("#3461: resting on a task prepares it without marking it read, leaving releases just that preview", async () => {
  const row = page.getByTestId("task").filter({ hasText: "Launch check" });
  const key = await row.getAttribute("data-key");
  expect(key).toBeTruthy();
  const { gatewayId, target } = (await hello()).state.connection;
  await send({ type: "markTask", key, unread: true, opened: false, stamp: { gatewayId, target } });
  const unread = async () =>
    Object.values((await hello()).state.tasksByBot)
      .flat()
      .find((task) => task.key === key)?.unread;
  await expect.poll(unread).toBe(true);
  const status = async () => (await hello()).state.transcripts[key!]?.status;
  await expect.poll(status).toBeUndefined();
  await row.hover();
  await expect.poll(status).toBe("ready");
  await expect(row).not.toHaveAttribute("aria-current", "true");
  const answer = page
    .getByTestId("transcript")
    .getByText("Hello from the scripted bot.", { exact: true });
  await expect(answer).toBeVisible();
  await page.getByTestId("composer-input").hover();
  await expect.poll(status).toBeUndefined();
  expect(await unread()).toBe(true);
  await expect(answer).toBeVisible();
});

test("#3461: reloading after a hover releases the preview and restores the selected task", async () => {
  const row = page.getByTestId("task").filter({ hasText: "Launch check" });
  const key = (await row.getAttribute("data-key"))!;
  const status = async () => (await hello()).state.transcripts[key]?.status;
  await row.hover();
  await expect.poll(status).toBe("ready");
  await page.getByTestId("composer-input").hover();
  await page.reload();
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot."),
  ).toBeVisible();
  await expect.poll(status).toBeUndefined();
});

test("#3461: resting on a bot prepares the chat it will resume without switching bots", async () => {
  const botId = await createBot("Willow");
  const { key } = (await send({ type: "newTask", botId, label: "Reading list" })) as {
    key: string;
  };
  const willow = page.getByTestId("bot").filter({ hasText: "Willow" });
  const juniper = page.getByTestId("bot").filter({ hasText: "Juniper" });
  const chat = page.getByTestId("task").filter({ hasText: "Reading list" });
  const status = async () => (await hello()).state.transcripts[key]?.status;
  await willow.click();
  await chat.click();
  await expect(chat).toHaveAttribute("aria-current", "true");
  await expect.poll(status).toBe("ready");
  await juniper.click();
  await expect.poll(status).toBeUndefined();
  await willow.hover();
  await expect.poll(status).toBe("ready");
  await expect(juniper).toHaveAttribute("aria-current", "true");
  await willow.click();
  await expect(chat).toHaveAttribute("aria-current", "true");
  await page.getByTestId("composer-input").hover();
  await expect.poll(status).toBe("ready");
  await juniper.click();
  await expect.poll(status).toBeUndefined();
});

test("F-307: a PDF the bot hands over is drawn in the Work pane of the built window", async () => {
  // Made in Juniper's own folder under the engine's home, as its agent writes a file; the scripted
  // agent hands it over with the engine's send_file, over the engine's tool server.
  const bot = (await hello()).state.bots.find((each) => each.name === "Juniper");
  expect(bot, "the bot the test before made").toBeDefined();
  const pdf = twoPagePdf();
  const folder = join(USER_DATA, "engine", "bots", bot!.id, "out");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "reviews-draft.pdf"), pdf);
  // Its row opens its chat.
  const juniper = page.getByTestId("bot-list").getByRole("button", { name: /^Juniper(,|$)/ });
  if ((await juniper.getAttribute("aria-current")) !== "true") await juniper.click();
  const transcript = page.getByTestId("transcript");
  const composer = page.getByTestId("composer-input");
  await composer.fill("Please hand over out/reviews-draft.pdf");
  await composer.press("Enter");
  await expect(transcript.getByText(HANDED_OVER, { exact: true })).toHaveCount(1, {
    timeout: 30_000,
  });
  await transcript
    .getByRole("button", { name: /^reviews-draft\.pdf, .*Open in the Work pane\.$/ })
    .click();
  const work = page.getByTestId("work-panel");
  const reader = work.getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "pdf", { timeout: 30_000 });
  await expect(reader.locator(".pdf-page")).toHaveCount(2);
  await expect(reader.locator(".pdf-page").first()).toHaveAttribute("aria-label", "Page 1 of 2");
  // Drawn by the reader's worker from the built window's own file:// page, not only sized: the
  // pages say they are drawn, the first carries its text in dark ink, and nothing says it can't
  // be shown.
  await expect(reader.locator(".pdf-page[data-drawn]")).toHaveCount(2, { timeout: 30_000 });
  const ink = await reader
    .locator(".pdf-canvas")
    .first()
    .evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      let dark = 0;
      for (let at = 0; at < data.length; at += 4)
        if (data[at]! < 128 && data[at + 3]! > 0) dark += 1;
      return dark;
    });
  expect(ink).toBeGreaterThan(50);
  await expect(reader.getByTestId("artifact-cannot")).toHaveCount(0);
  // In a narrow window Work is a modal drawer that blocks the sidebar's New Task shortcut.
  await work.getByRole("button", { name: "Close work panel" }).click();
  await expect(work).toBeHidden();
});

test("the window answers while the frame of a bot's page is busy", async () => {
  const bot = (await hello()).state.bots.find((each) => each.name === "Juniper");
  expect(bot, "the bot made above").toBeDefined();
  const folder = join(USER_DATA, "engine", "bots", bot!.id, "out");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "ridge-loop.html"), "<h1>Ridge loop</h1>");
  writeFileSync(
    join(folder, "planets.tsx"),
    "export default function Planets() { return <h1>Planets</h1>; }",
  );
  const transcript = page.getByTestId("transcript");
  const composer = page.getByTestId("composer-input");
  // Drawn under its message, where nothing of it runs, and one that runs in the chat.
  const said = transcript.getByText(HANDED_OVER, { exact: true });
  for (const [asked, drawn, heading] of [
    ["Please hand over out/ridge-loop.html", "handed-page", "Ridge loop"],
    ["publish page out/planets.tsx", "interactive-page", "Planets"],
  ] as const) {
    const before = await said.count();
    await composer.fill(asked);
    await composer.press("Enter");
    await expect(said).toHaveCount(before + 1, { timeout: 30_000 });
    const post = transcript.getByTestId(drawn);
    const inside = post.frameLocator("iframe");
    await expect(post).toHaveCount(1, { timeout: 30_000 });
    await post.scrollIntoViewIfNeeded();
    await expect(inside.getByRole("heading", { name: heading })).toBeVisible({ timeout: 30_000 });
    // Both are measured before the test fails, so one run says it of each. A window on the frame's
    // own thread would wait all of it; one that is covered takes a turn each second.
    expect
      .soft(
        await longestWait(page, inside.locator("body")),
        `${heading}: the window's longest wait`,
      )
      .toBeLessThan(BUSY_MS / 2);
  }
});

test("F-735: Settings and New Task do the same thing once by menu or keyboard", async () => {
  // CDP reaches the window, not the native menu. Take each click's shortcut into the window.
  const shortcuts: MenuShortcut[] = [];
  const menu = applicationMenu(
    process.platform,
    true,
    (shortcut) => shortcuts.push(shortcut),
    () => {},
  );
  const choose = async (label: string) => {
    const item = menu
      .flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []))
      .find((entry) => entry.label === label)!;
    (item.click as () => void)();
    expect(shortcuts).toHaveLength(1);
    await page.evaluate((shortcut) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { ...shortcut, cancelable: true }));
    }, shortcuts.pop()!);
  };
  const bot = (await hello()).state.bots.find((each) => each.name === "Juniper")!;
  const tasks = async () => (await hello()).state.tasksByBot[bot.id]!.length;
  const settings = page.getByRole("navigation", { name: "Settings" });
  for (const keyboard of [false, true]) {
    if (keyboard) await page.keyboard.press("ControlOrMeta+,");
    else await choose("Settings…");
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    const before = await tasks();
    if (keyboard) await page.keyboard.press("ControlOrMeta+t");
    else await choose("New Task");
    await expect.poll(tasks).toBe(before + 1);
    await expect(page.getByTestId("composer-input")).toBeFocused();
    expect(await tasks()).toBe(before + 1);
  }
});

test("#9097: the packaged app updates this Mac from the chat, and has no batch controls", async () => {
  const offered = () =>
    page.evaluate(async () => {
      const { desktopUpdates } = (
        window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
      ).clawtrateHost;
      return {
        computers: "computers" in desktopUpdates,
        thisMac: "thisMac" in desktopUpdates,
        last: (await desktopUpdates.thisMac?.get())?.last,
      };
    });
  const mac = process.platform === "darwin";
  // The app's side of it loads just after the window.
  await expect.poll(offered).toEqual({ computers: true, thisMac: mac, ...(mac && { last: null }) });
  await expect(page.getByRole("button", { name: /^(Update all|Review updates)$/ })).toHaveCount(0);
});

test("starts with the update tracks compiled into the packaged app", async () => {
  const updates = await page.evaluate(() =>
    (
      window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
    ).clawtrateHost.desktopUpdates.get(),
  );
  expect(updates).toMatchObject({ preferenceIssue: null, pendingTrack: null });
  // A build with a feed checks by itself at launch, and that read may end before this one.
  if (!updates.tracks.length) expect(updates).toMatchObject({ revision: 0, lastCheck: null });
  const tracks = updates.tracks.map(({ track }) => track);
  const supported = ["stable", "nightly"] as const;
  expect(tracks).toEqual(supported.filter((track) => tracks.includes(track)));
  if (tracks.length) {
    for (const { source } of updates.tracks)
      expect(new URL(`https://${source}`).hostname).toBe(source);
    expect(updates.selectedTrack).toBe(
      tracks.find((track) => track === updates.runningTrack) ?? tracks[0],
    );
    expect(["not-checked", "offered", "nothing-newer"]).toContain(updates.state.kind);
    return;
  }
  // Linux has no update the app can fetch, which it says before it looks for a track.
  const reason = LINUX ? "unsupported-system" : "not-configured";
  expect(updates).toMatchObject({
    state: { kind: "failed", stage: "check", reason },
    selectedTrack: null,
  });
  const reply = await page.evaluate(
    (revision) =>
      (
        window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
      ).clawtrateHost.desktopUpdates.check("stable", revision),
    updates.revision,
  );
  expect(reply).toEqual({ outcome: "invalid", snapshot: updates });
});

test("names its window Clawtrate, as Windows sees it", async () => {
  test.skip(!WINDOWS, "on macOS the page's title above is the window's title");
  // The window is shown once its page has painted; until then Windows reports no title.
  await expect.poll(() => mainWindowTitle(APP_PID), { timeout: 20_000 }).toBe("Clawtrate");
});

test("#6985: shows one window, titled Clawtrate, of the class its desktop entry is named for, as the X server has it", async () => {
  test.skip(!LINUX, "the X server's view of the window is checked on Linux");
  // A desktop finds the entry of a window's app by the window's class: `clawtrate` belongs to
  // clawtrate.desktop. Read from the X server, each window of the app's process that a desktop
  // lists, a tooltip left by the tests before aside; the window is shown once its page has painted.
  const entry = DESKTOP_ENTRY.replace(/\.desktop$/, "");
  await expect
    .poll(() => shownWindows(APP_PID), { timeout: 20_000 })
    .toEqual([{ title: "Clawtrate", class: [entry, entry] }]);
});

test("F-523: the Windows menu stays clear of the caption buttons at launch and after reload", async () => {
  test.skip(!WINDOWS, "only the Windows window draws its caption buttons over the page");
  // Windows' own buttons, where Chromium's Window Controls Overlay says they are, in CSS px.
  const frame = () =>
    page.evaluate(() => {
      const overlay = (
        navigator as Navigator & {
          windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect };
        }
      ).windowControlsOverlay;
      const area = overlay?.getTitlebarAreaRect();
      const row = document.querySelector<HTMLElement>(".titlebar");
      // The brand opens the window's menu.
      const menu = row?.querySelector(".window-menu")?.getBoundingClientRect();
      return {
        visible: overlay?.visible ?? null,
        // A second title or menu strip adds height beyond the window's resize borders.
        borderWidth: outerWidth - innerWidth,
        borderHeight: outerHeight - innerHeight,
        // The free area starts after the buttons in a right-to-left window.
        area: area ? { x: area.x, y: area.y, right: area.right, height: area.height } : null,
        caption: area ? innerWidth - area.width : null,
        row: row
          ? {
              height: row.getBoundingClientRect().height,
              padding: parseFloat(getComputedStyle(row).paddingRight),
              fill: getComputedStyle(row).backgroundColor,
              menu: menu ? { left: menu.left, right: menu.right, bottom: menu.bottom } : null,
            }
          : null,
        named: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
      };
    });
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.getByTestId("bot-list")).toBeVisible({ timeout: 30_000 });
    const menu = page.getByTestId("titlebar").getByRole("button", { name: /^Clawtrate\b/ });
    await expect(menu).toHaveAttribute("aria-haspopup", "menu");
    await expect.poll(async () => (await frame()).visible).toBe(true);
    const { area, caption, row, named, borderWidth, borderHeight } = await frame();
    // Allow rounding to device pixels at fractional display scales.
    expect(borderHeight).toBeLessThanOrEqual(borderWidth + 2);
    expect(area).toMatchObject({ y: 0, height: 40 });
    // Three buttons, 137 DIP in all on Windows 11, at the page's zoom of 100%.
    expect(caption).toBeGreaterThanOrEqual(130);
    expect([0, caption]).toContain(area!.x);
    expect(row!.height).toBe(40);
    expect(row!.padding).toBeCloseTo(caption! - area!.x + 12, 1);
    // 12 px in, less the 6 px the brand keeps around itself for its focus ring.
    expect(row!.menu!.left).toBeCloseTo(area!.x + 6, 1);
    expect(row!.menu!.right).toBeLessThanOrEqual(area!.right);
    expect(row!.menu!.bottom).toBeCloseTo(36, 1);
    expect(named).toBe(row!.fill);
  }
});

test("shows tasks needing attention as an overlay on its taskbar button, and clears it at zero", async () => {
  test.skip(
    !WINDOWS,
    LINUX
      ? "the count a Linux desktop shows on the app's icon is not read from outside yet"
      : "the macOS dock badge is not read from outside yet",
  );
  // Two phases, each with room for two of the slowest reads.
  test.setTimeout(150_000);
  // The page reports the count through the bridge, as the renderer does for
  // waiting or unread tasks; the main process sets the overlay icon, whose description
  // Windows gives as the taskbar button's help text. The button is the one
  // with the app's own id, the bundle id its installer gives its shortcuts,
  // from the first launch on: not the executable's path.
  const setBadge = (count: number) =>
    page.evaluate((value) => {
      (
        window as unknown as { clawtrateHost: { setBadge(n: number): void } }
      ).clawtrateHost.setBadge(value);
    }, count);
  const steps = overlay.begin();
  const phase = async (name: OverlayStep["phase"], count: number, expected: string) => {
    const step: OverlayStep = {
      phase: name,
      expected,
      started: Date.now(),
      badgeCallReturned: false,
      reads: [],
    };
    steps.push(step);
    await setBadge(count);
    step.badgeCallReturned = true;
    await expect
      .poll(() => taskbarOverlayDescription(APP_ID, step.reads), { timeout: 45_000 })
      .toBe(expected);
  };
  try {
    await phase("set", 3, "3 tasks need attention");
    await phase("clear", 0, "");
  } catch (error) {
    // A report CI keeps, in this test's output folder; the test fails with its own error.
    await overlay.failed(test.info());
    throw error;
  }
});

test("hands a second launch to the running app instead of starting another", async () => {
  // The same data folder, so the same single-instance lock. The second process
  // must exit by itself, successfully, and leave the first one and its one window.
  // Never a packaged app without a sandbox, even one that only hands over to the running app.
  // The run's temporary home, temporary folder and working folder, as the first launch had.
  const place = launchPlace(process.env.CLAWTRATE_PACKAGED_PLACE!);
  const second = spawn(
    packagedExecutable(APP),
    [`--user-data-dir=${USER_DATA}`, `--clawtrate-setup-sandbox=${SANDBOX}`],
    {
      cwd: place.cwd,
      env: place.env,
      stdio: "ignore",
    },
  );
  const exited = new Promise<number | null>((resolve) => second.once("exit", resolve));
  const code = await Promise.race([
    exited,
    new Promise<"running">((resolve) => setTimeout(() => resolve("running"), 15_000)),
  ]);
  if (code === "running") second.kill();
  expect(code, "the second launch's exit code").toBe(0);
  expect(() => process.kill(APP_PID, 0), "the first app is still running").not.toThrow();
  await page.waitForTimeout(500);
  expect(browser.contexts().flatMap((context) => context.pages())).toHaveLength(1);
});

test("#103: the system opens Clawtrate's links with this app, by the command the app reads", () => {
  if (LINUX) {
    // Only the package installs the desktop entry that names the scheme; a folder that was never
    // installed has none.
    test.skip(
      realpathSync(APP) !== INSTALLED_APP,
      `the package installs the app in ${INSTALLED_APP}; this one was never installed`,
    );
    // As a new account sees the system: the run's home has no choices of its own.
    const place = launchPlace(process.env.CLAWTRATE_PACKAGED_PLACE!);
    const text = installedEntry(place.env);
    expect(text, `the installed ${DESKTOP_ENTRY}`).not.toBeNull();
    const entry = desktopEntry(text!);
    expect(entry.get("Type")).toBe("Application");
    expect(entry.get("MimeType")?.split(";")).toContain(`x-scheme-handler/${CHAT_LINK_SCHEME}`);
    // The app, then `--` and the link: what `linkArgument` reads (src/main/links.ts).
    const command = entry.get("Exec");
    const parts = /^"?(\/[^"\s]+)"? -- %u$/.exec(command ?? "");
    expect(parts, `the entry's command: ${command}`).not.toBeNull();
    expect(realpathSync(parts![1]!)).toBe(realpathSync(packagedExecutable(APP)));
    const chosen = execFileSync(
      "xdg-mime",
      ["query", "default", `x-scheme-handler/${CHAT_LINK_SCHEME}`],
      { env: place.env, encoding: "utf8" },
    );
    expect(chosen.trim(), "the system's choice for the scheme").toBe(DESKTOP_ENTRY);
    return;
  }
  if (!WINDOWS) {
    // macOS reads the scheme from the bundle and hands each link over as `open-url`.
    const types = execFileSync(
      "plutil",
      ["-extract", "CFBundleURLTypes", "json", "-o", "-", join(APP, "Contents", "Info.plist")],
      { encoding: "utf8" },
    );
    expect(JSON.parse(types)).toEqual([
      {
        CFBundleURLName: "Clawtrate link",
        CFBundleTypeRole: "Editor",
        CFBundleURLSchemes: [CHAT_LINK_SCHEME],
      },
    ]);
    return;
  }
  // Only the installer registers it (installer.nsh); a folder that was never installed has none.
  test.skip(
    !existsSync(join(APP, "Uninstall Clawtrate.exe")),
    "the app in win-unpacked was never installed",
  );
  const key = `HKCU\\Software\\Classes\\${CHAT_LINK_SCHEME}`;
  /** A string value under the key, or null when it isn't there. */
  const value = (path: string, name: string | null): string | null => {
    const read = spawnSync("reg", ["query", path, ...(name === null ? ["/ve"] : ["/v", name])], {
      encoding: "utf8",
    });
    if (read.status !== 0) return null;
    return /\sREG_SZ(?: {4}(.*?))?\r?$/m.exec(read.stdout)?.[1] ?? "";
  };
  expect(value(key, null)).toBe("URL:Clawtrate link");
  expect(value(key, "URL Protocol")).toBe("");
  const command = value(`${key}\\shell\\open\\command`, null);
  // The app, quoted, then `--` and the link: what `linkArgument` reads (src/main/links.ts).
  const parts = /^"([^"]+)" -- "%1"$/.exec(command ?? "");
  expect(parts, `the registered command: ${command}`).not.toBeNull();
  expect(realpathSync.native(parts![1]!).toLowerCase()).toBe(
    realpathSync.native(packagedExecutable(APP)).toLowerCase(),
  );
});

test("#1125: a chat link given to a second launch reaches the open window, and its words wait in the message box", async () => {
  // As Windows starts the app for a link, and as a second launch on a Mac can be given one.
  const { state } = await hello();
  const bot = state.bots.find(({ name }) => name === "Juniper")!.id;
  const gateway = state.connection.gatewayId!;
  const text = "Words from a link";
  // Beside the page's own listener: what the preload hands on, and that it comes once.
  await page.evaluate(() => {
    const at = window as unknown as {
      clawtrateHost: { onChatLink(listener: (link: unknown) => void): () => void };
      linksHeard: unknown[];
      stopHearing: () => void;
    };
    at.linksHeard = [];
    at.stopHearing = at.clawtrateHost.onChatLink((link) => at.linksHeard.push(link));
  });
  const heard = () =>
    page.evaluate(() => (window as unknown as { linksHeard: unknown[] }).linksHeard);
  const place = launchPlace(process.env.CLAWTRATE_PACKAGED_PLACE!);
  const second = spawn(
    packagedExecutable(APP),
    [
      `--user-data-dir=${USER_DATA}`,
      `--clawtrate-setup-sandbox=${SANDBOX}`,
      "--",
      `${CHAT_LINK_SCHEME}://chat?bot=${bot}&gateway=${gateway}&text=${encodeURIComponent(text)}`,
    ],
    { cwd: place.cwd, env: place.env, stdio: "ignore" },
  );
  const code = await Promise.race([
    new Promise<number | null>((resolve) => second.once("exit", resolve)),
    sleep(15_000).then(() => "running" as const),
  ]);
  if (code === "running") second.kill();
  expect(code, "the second launch's exit code").toBe(0);
  const link = { id: expect.any(Number), status: "valid", link: { bot, gateway, text } };
  await expect.poll(heard).toEqual([link]);
  const composer = page.getByTestId("composer-input");
  await expect(composer).toHaveValue(text);
  await expect(page.getByTestId("transcript").getByText(text, { exact: true })).toHaveCount(0);
  expect(await heard(), "it came once").toEqual([link]);
  // The box empty again for the tests after this one.
  await composer.fill("");
  await page.evaluate(() => (window as unknown as { stopHearing(): void }).stopHearing());
});

test("#4760: closing and reopening the window keeps the chat and the unsent words", async () => {
  test.skip(process.platform !== "darwin", "Mac only: elsewhere closing the window quits");
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Juniper(,|$)/ })
    .click();
  // Its row opens the task it was last in, a new one by now. The bot's reply is in its main chat.
  await page
    .getByRole("list", { name: "Juniper's tasks" })
    .getByRole("button", { name: "Main", exact: true })
    .click();
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByText("Hello from the scripted bot.", { exact: true })).toBeVisible();
  const composer = page.getByTestId("composer-input");
  await composer.fill("Words not sent yet");
  const loadedAt = () => page.evaluate(() => performance.timeOrigin);
  const before = await loadedAt();
  // The app's windows as macOS has them: the page itself says it is visible for as long as this
  // check drives it.
  const windows = () =>
    Number(
      execFileSync(
        "/usr/bin/osascript",
        [
          "-e",
          `tell application "System Events" to count windows of (first application process whose unix id is ${APP_PID})`,
        ],
        { encoding: "utf8", timeout: 12_000 },
      ),
    );
  expect(windows()).toBe(1);
  // File › Close Window, as the person chooses it: the native menu, through System Events. A
  // question from macOS about permission ends the check at the time limit instead of holding it.
  execFileSync(
    "/usr/bin/osascript",
    [
      "-e",
      `tell application "System Events" to tell (first application process whose unix id is ${APP_PID})
      set frontmost to true
      click menu item "Close Window" of menu "File" of menu bar 1
    end tell`,
    ],
    { timeout: 12_000 },
  );
  await expect.poll(windows).toBe(0);
  expect(() => process.kill(APP_PID, 0), "the app still runs").not.toThrow();
  // Opening Clawtrate again, as a second launch does.
  const place = launchPlace(process.env.CLAWTRATE_PACKAGED_PLACE!);
  const again = spawn(
    packagedExecutable(APP),
    [`--user-data-dir=${USER_DATA}`, `--clawtrate-setup-sandbox=${SANDBOX}`],
    { cwd: place.cwd, env: place.env, stdio: "ignore" },
  );
  const code = await Promise.race([
    new Promise<number | null>((resolve) => again.once("exit", resolve)),
    sleep(15_000).then(() => "running" as const),
  ]);
  if (code === "running") again.kill();
  expect(code, "the second launch's exit code").toBe(0);
  await expect.poll(windows).toBe(1);
  expect(browser.contexts().flatMap((context) => context.pages())).toHaveLength(1);
  expect(await loadedAt(), "the same page, never loaded again").toBe(before);
  await expect(transcript.getByText("Hello from the scripted bot.", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue("Words not sent yet");
  // The box empty again for the tests after this one.
  await composer.fill("");
});

test("runs its renderer in the operating system's sandbox", () => {
  expect(Number.isInteger(APP_PID) && APP_PID > 1).toBe(true);
  if (WINDOWS) {
    // Room for PowerShell's first compile of the token reader (see integrityLevels).
    test.setTimeout(150_000);
    // Chromium starts a sandboxed renderer on Windows with a restricted token at
    // untrusted integrity, and the main process keeps the user's own level. The
    // integrity level is read from each process's token, from outside.
    // This assertion has never been seen to fail: the packaged Windows app,
    // started with the sandbox turned off (--no-sandbox or
    // ELECTRON_DISABLE_SANDBOX=1), crashes at once with an access violation
    // (0xC0000005) before any renderer exists, so no unsandboxed renderer could
    // be produced to read.
    const renderers = helpers().filter(({ command }) => /\s--type=renderer(\s|$)/.test(command));
    expect(renderers.length, "the app's renderer processes").toBeGreaterThan(0);
    const levels = integrityLevels([APP_PID, ...renderers.map(({ pid }) => pid)]);
    // One can end before its level is read, as the frame of a page that was closed does.
    const now = new Set(helpers().map(({ pid }) => pid));
    const read = renderers.filter(({ pid }) => levels.get(pid) !== undefined || now.has(pid));
    expect(read.length, "renderers that still ran").toBeGreaterThan(0);
    for (const { pid } of read)
      expect(levels.get(pid), `integrity level of renderer ${pid}`).toBe(0);
    for (const { pid, command } of renderers)
      expect(command, `renderer ${pid}`).not.toMatch(/\s--no-sandbox(\s|$)/);
    expect(levels.get(APP_PID), "integrity level of the main process").toBeGreaterThan(0);
    return;
  }
  if (LINUX) {
    // On Linux Chromium confines each renderer with a seccomp-BPF filter in a PID namespace
    // of its own, whether user namespaces or the setuid chrome-sandbox helper made it. The kernel's
    // account of each process, read from outside it, shows both: a sandboxed renderer's seccomp
    // mode is 2 and it has a PID in two namespaces or more, while an unsandboxed process, the main
    // one here, has no filter and one PID. The renderers run under Chromium's zygotes, not under
    // the app, so every process under the app is looked at.
    const renderers = processTree(APP_PID).filter(({ command }) =>
      /\s--type=renderer(\s|$)/.test(command),
    );
    expect(renderers.length, "the app's renderer processes").toBeGreaterThan(0);
    for (const { pid, command } of renderers) {
      expect(command, `renderer ${pid}`).not.toMatch(/\s--no-sandbox(\s|$)/);
      const { seccomp, nspid } = confinement(pid);
      expect(seccomp, `seccomp mode of renderer ${pid}`).toBe(2);
      expect(nspid.length, `PID namespaces of renderer ${pid}`).toBeGreaterThanOrEqual(2);
    }
    expect(confinement(APP_PID), "the main process").toEqual({ seccomp: 0, nspid: [APP_PID] });
    return;
  }
  // The page having no Node globals says nothing about the sandbox; context
  // isolation alone gives that. So the evidence is the renderer process
  // itself, from outside it. Its launch arguments show how Chromium started
  // it: a sandboxed renderer gets --seatbelt-client, the pipe over which it
  // receives its Seatbelt profile and enters it before running any page code,
  // and an unsandboxed one gets --no-sandbox and no seatbelt client. The
  // kernel then confirms the process is actually confined. Neither can be
  // satisfied when `sandbox: false` or a missing app.enableSandbox() lets the
  // renderer run unsandboxed, which is what this test exists to catch.
  const renderers = helpers().filter(({ command }) => /\s--type=renderer(\s|$)/.test(command));
  expect(renderers.length, "the app's renderer processes").toBeGreaterThan(0);
  for (const { pid, command } of renderers) {
    expect(command, `renderer ${pid}`).toMatch(/\s--seatbelt-client=\d+(\s|$)/);
    expect(command, `renderer ${pid}`).not.toMatch(/\s--no-sandbox(\s|$)/);
    expect(kernelSaysSandboxed(pid), `sandbox_check for renderer ${pid}`).toBe(1);
  }
  // The same query tells an unsandboxed process apart: the main process is not sandboxed.
  expect(kernelSaysSandboxed(APP_PID), "sandbox_check for the main process").toBe(0);
});

test("F-143: the Mac app includes both computer executables and leaves the staged connection idle", () => {
  test.skip(process.platform !== "darwin", "Mac only");
  const module = realpathSync(join(APP, "Contents", "Helpers", "ClawtrateLink.node"));
  checkUniversal(module);
  expect(computerLinkIdle(APP, APP_PID)).toBe(true);
  for (const name of ["ClawtrateConsole", "cua-driver"]) {
    const file = lstatSync(join(APP, "Contents", "Helpers", name));
    expect(file.isFile(), name).toBe(true);
    expect(file.mode & 0o100, name).toBeTruthy();
  }
});

test("#6292: the app's own engine carries the sender its build was given, and no other", () => {
  const sender = process.env.CLAWTRATE_PACKAGED_SENDER;
  test.skip(sender === undefined, "Only a check build made here is given one");
  const scripts = appScripts(archive());
  expect(scripts.some((text) => holdsLiteral(text, sender!))).toBe(true);
  expect(scripts.filter((text) => text.includes("push.clawtrate.dev"))).toEqual([]);
});

test("#8605: a package made outside a release doesn't hold the address a release notifies through", () => {
  const scripts = appScripts(archive());
  expect(scripts).not.toEqual([]);
  expect(scripts.filter((text) => text.includes(PUSH_SENDER_URL))).toEqual([]);
});

test("a package made with CLAWTRATE_APPS=off has an engine without apps, and its window shows none", async () => {
  test.skip(!appsAskedOff(process.env.CLAWTRATE_APPS), "Only for a package made with apps off");
  expect(appsProblem(archive(), "off")).toBeUndefined();
  const { state } = await hello();
  expect(state.connection).toMatchObject({ status: "connected", apps: false });
  expect(state.apps).toBeUndefined();
  await expect(page.getByRole("button", { name: "Routines", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Apps", exact: true })).toHaveCount(0);
  await expect(page.getByText("Apps", { exact: true })).toHaveCount(0);
  // Search names what it looks through: no apps among it.
  await page.keyboard.press("ControlOrMeta+k");
  const search = "Search bots, tasks, messages, files, links and settings";
  await expect(page.getByPlaceholder(search, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("#3636: the Mac app includes its speech helper, and a setup sandbox has no Dictate and never starts it", async () => {
  expect(
    await page.evaluate(
      () => "speech" in (window as unknown as { clawtrateHost: object }).clawtrateHost,
    ),
  ).toBe(false);
  test.skip(process.platform !== "darwin", "Mac only");
  const file = lstatSync(join(APP, "Contents", "Helpers", "ClawtrateSpeech"));
  expect(file.isFile()).toBe(true);
  expect(file.mode & 0o100).toBeTruthy();
  expect(helpers().filter(({ command }) => command.includes("ClawtrateSpeech"))).toEqual([]);
});

/** The files the app's main process has mapped, its loaded modules among them. */
const mapped = () =>
  execFileSync("lsof", ["-p", String(APP_PID), "-Fn"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1));

test("#3938: the Mac app carries the signed module that keeps a waiting question's notification at a quit, and has loaded it", () => {
  test.skip(process.platform !== "darwin", "Mac only");
  const module = realpathSync(join(APP, "Contents", "Helpers", "ClawtrateNotices.node"));
  execFileSync("codesign", ["--verify", "--strict", module]);
  expect(mapped()).toContain(module);
});

test("feels the trackpad on a Mac through its own signed module, and offers no feedback elsewhere", async () => {
  type Host = { clawtrateHost: { haptic?: (kind: string) => void } };
  const offered = await page.evaluate(
    () => typeof (window as unknown as Host).clawtrateHost.haptic,
  );
  if (process.platform !== "darwin") {
    expect(offered).toBe("undefined");
    return;
  }
  expect(offered).toBe("function");
  // The main process loaded the module from the app's Helpers when it started: it is mapped there.
  const loaded = realpathSync(join(APP, "Contents", "Helpers", "ClawtrateHaptics.node"));
  expect(mapped()).toContain(loaded);
  // A moment from the page reaches it, and the window goes on answering.
  await page.evaluate(() => (window as unknown as Host).clawtrateHost.haptic!("align"));
  expect(await page.evaluate(() => document.title)).toBeTruthy();
});

test("keeps the fuses it was packaged with", async () => {
  // Read from the binary as it was built or installed: Node's own entry points
  // off, and only its archive loaded, checked against its hash.
  expect(await fuseMismatches(packagedExecutable(APP), process.platform)).toEqual([]);
});

test("F-561: carries the build's date and commit, and shows them under Settings → Updates", async () => {
  const updates = await page.evaluate(() =>
    (
      window as unknown as { clawtrateHost: { desktopUpdates: DesktopUpdates } }
    ).clawtrateHost.desktopUpdates.get(),
  );
  // The commit this checkout's build was made from, and the build's own date.
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  expect(updates.build).toEqual({
    releaseDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    commit,
  });
});

test("stays on its own content", async () => {
  // A navigation the page starts is refused, and so is a window for anything
  // but the web. Checked from inside the page: the refused navigation leaves
  // Playwright waiting for one to finish.
  const result = await page.evaluate(async () => {
    const before = location.href;
    const bots = () => document.querySelectorAll('[data-testid="bot"]').length;
    const shown = bots();
    const win = window.open("file:///etc/hosts");
    location.href = "https://example.invalid/";
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return {
      windowRefused: win === null,
      stayed: location.href === before,
      shown,
      botsStill: bots() === shown,
    };
  });
  // Both bots made above are still shown.
  expect(result).toEqual({ windowRefused: true, stayed: true, shown: 2, botsStill: true });
  expect(browser.contexts().flatMap((context) => context.pages())).toHaveLength(1);
});

test("#6985: a Linux copy quit with SIGTERM exits 0 and leaves none of its processes, its zygotes included", async () => {
  test.skip(!LINUX, "the zygotes are Chromium's on Linux");
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "quit-")),
  );
  let tree: TreeProcess[] = [];
  await withCopy(
    dir,
    [],
    () => {},
    async (_shown, pid) => {
      tree = processTree(pid);
      // They name no data folder: a look for the copy's folder alone would miss them.
      expect(
        tree.filter(({ command }) => /\s--type=zygote(\s|$)/.test(command)).length,
        "the copy's zygotes",
      ).toBeGreaterThan(0);
    },
  );
  // withCopy sent SIGTERM, as the system does at logout, and saw the copy exit 0 within 15
  // seconds and every process under it end within 10 seconds after.
  expect(stillRunning(tree), "the copy's processes, still running").toEqual([]);
});

test("F-393: checking spelling asks for no dictionary", async () => {
  // Windows checks spelling with its own checker. For a language it has no
  // checker for, Chromium falls back to a Hunspell dictionary and downloads it
  // the first time, in a request the browser process makes outside the
  // session's request filter. Faroese has a Hunspell dictionary, and a
  // Windows without Faroese installed has no checker for it, so a second copy
  // of the app with Faroese as its spelling language would take that path as
  // it starts. Its network log, complete once it has quit, shows every
  // request, and none may be for a dictionary, from a host or from a file.
  // macOS builds no Hunspell fallback, so nothing asks for one there either.
  // On Linux Hunspell is the only checker, so the copy would ask for Faroese's
  // dictionary there too, as for any language.
  test.setTimeout(120_000);
  // A new folder each time: one that already holds a dictionary never asks for it.
  const spelling = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "spelling-")),
  );
  const netLog = join(spelling, "net-log.json");
  const copyFlags = [`--log-net-log=${netLog}`, "--no-proxy-server"];
  // Pictures for the copy's page to ask for, from a port on this machine that refuses them.
  const pictures = createServer((socket) => socket.destroy());
  const soFar = () => {
    try {
      return requestsSoFar(readFileSync(netLog, "utf8"));
    } catch (error) {
      // Chromium may not have created the file yet, or may hold it on Windows.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EBUSY") throw error;
      return [];
    }
  };
  try {
    await once(pictures.listen(0, "127.0.0.1"), "listening");
    const picturesAt = `https://127.0.0.1:${(pictures.address() as AddressInfo).port}/`;
    await withCopy(
      spelling,
      copyFlags,
      (data) => {
        writeFileSync(
          join(data, "Preferences"),
          JSON.stringify({ spellcheck: { dictionaries: ["fo"] } }),
        );
      },
      async (shown) => {
        // Chromium writes events only once 15 are waiting, and an idle app logs
        // none, so a request can sit unwritten until the app quits. Each picture
        // the page asks for adds events, and events are written in the order they
        // happen, so asking for one more picture until one shows brings every
        // earlier event to disk, a dictionary request at startup included, and
        // shows the log is being written.
        let picture = 0;
        await expect
          .poll(
            async () => {
              await shown.evaluate((url) => {
                new Image().src = url;
              }, `${picturesAt}${picture++}.png`);
              return soFar().some((url) => url.startsWith(picturesAt));
            },
            { timeout: 30_000, message: "the log on disk shows a picture's request" },
          )
          .toBe(true);
      },
    );
  } finally {
    pictures.close();
  }
  expect(
    dictionaryRequests(readFileSync(netLog, "utf8")),
    "the dictionaries the network log shows requests for",
  ).toEqual([]);
});

test("#311: the Windows app quit and opened again keeps its engine, bot, tasks and chat, and answers", async () => {
  // Two processes in turn on one data folder of this test's own, each quit by the close message
  // Windows sends at sign-out and checked gone with every helper before the next starts. The
  // run's app keeps running alongside.
  test.skip(!WINDOWS, "the Keychain check's launches reopen a profile on macOS");
  test.setTimeout(240_000);
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "reopen-")),
  );
  // Names of this test's own, so nothing another test made can stand in for them.
  const nonce = randomBytes(4).toString("hex");
  const name = `Rowan ${nonce}`;
  const label = `Reopen check ${nonce}`;
  const before = `Say hello before the quit ${nonce}`;
  const after = `Say hello after reopening ${nonce}`;
  const reply = "Hello from the scripted bot.";
  type Engine = { pid: number; command: string };
  const engines = (pid: number): Engine[] =>
    helpers(pid).filter(({ command }) =>
      /\s--utility-sub-type=node\.mojom\.NodeService(\s|$)/.test(command),
    );
  /** An engine still running, by PID and command line together, whatever its command line names. */
  const running = (engine: Engine) =>
    windowsProcessesAgain().filter(
      ({ pid, command }) => pid === engine.pid && command === engine.command,
    );
  /** What the engine keeps: its identity, its bots, and the bot's tasks with the main one marked. */
  const kept = async (shown: Page, botId: string) => {
    const { state } = await hello(shown);
    return {
      gatewayId: state.connection.gatewayId,
      bots: state.bots.map((bot) => `${bot.id} ${bot.name}`).sort(),
      tasks: (state.tasksByBot[botId] ?? [])
        .map((task) => `${task.key}${task.isMain ? " main" : ""}`)
        .sort(),
      label: state.tasksByBot[botId]?.find((task) => task.title === label)?.key ?? null,
    };
  };
  // A reopened folder's engine may take longer than the default wait to answer again.
  const connected = async (shown: Page) => {
    await expect
      .poll(
        async () => {
          const { connection } = (await hello(shown)).state;
          return connection.status === "connected" && connection.gatewayId !== null;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  };
  // Set in each launch's check, which has run by the time its withCopy returns.
  let first!: { engine: Engine; botId: string } & Awaited<ReturnType<typeof kept>>;
  let second!: Engine;

  await withCopy(
    dir,
    [],
    () => {},
    async (shown, pid) => {
      await connected(shown);
      const engine = engines(pid);
      expect(engine, "the first process's engine").toHaveLength(1);
      const botId = await createBot(name, shown);
      const bot = shown
        .getByTestId("bot-list")
        .getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
      await expect(bot).toBeVisible({ timeout: 20_000 });
      await bot.click();
      const composer = shown.getByTestId("composer-input");
      await composer.fill(before);
      await composer.press("Enter");
      const transcript = shown.getByTestId("transcript");
      await expect(transcript.getByText(reply, { exact: true })).toHaveCount(1, {
        timeout: 30_000,
      });
      // The turn over before anything is saved and quit: a new bot's main task starts idle.
      await expect
        .poll(
          async () =>
            (await hello(shown)).state.tasksByBot[botId]?.find((task) => task.isMain)?.status,
        )
        .toBe("done");
      const { key } = (await send({ type: "newTask", botId, label }, shown)) as { key: string };
      // The bot's main task, which the turn was in, and the new one, both listed before the quit.
      await expect
        .poll(async () =>
          (await kept(shown, botId)).tasks
            .map((task) => (task === key ? "new" : task.endsWith(" main") ? "main" : task))
            .sort(),
        )
        .toEqual(["main", "new"]);
      first = { engine: engine[0]!, botId, ...(await kept(shown, botId)) };
      expect(first.label, "the new task, by its label").toBe(key);
      expect(first.bots).toContain(`${botId} ${name}`);
    },
  );
  // withCopy saw the first process exit 0 within 15 seconds of the close message and every
  // process naming the folder gone within 10 seconds after. Its engine is gone too.
  expect(running(first.engine), "the first process's engine, still running").toEqual([]);

  await withCopy(
    dir,
    [],
    () => {},
    async (shown, pid) => {
      // A new process with a new engine: the first and its engine are gone, checked above. Windows
      // can give either PID out again, so the PIDs alone prove nothing.
      await connected(shown);
      const engine = engines(pid);
      expect(engine, "the new process's own engine").toHaveLength(1);
      second = engine[0]!;
      // The same engine, read from the folder: its identity, every bot and the bot's tasks.
      expect((await hello(shown)).state.connection.gatewayId, "the engine's identity").toBe(
        first.gatewayId,
      );
      await expect
        .poll(async () => kept(shown, first.botId), { timeout: 20_000 })
        .toEqual({
          gatewayId: first.gatewayId,
          bots: first.bots,
          tasks: first.tasks,
          label: first.label,
        });
      // The chat as it was, then one more whole turn on it.
      await shown
        .getByTestId("bot-list")
        .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
        .click();
      const transcript = shown.getByTestId("transcript");
      await expect(transcript.getByText(before, { exact: true })).toHaveCount(1, {
        timeout: 30_000,
      });
      await expect(transcript.getByText(reply, { exact: true })).toHaveCount(1);
      const composer = shown.getByTestId("composer-input");
      await composer.fill(after);
      await composer.press("Enter");
      await expect(transcript.getByText(reply, { exact: true })).toHaveCount(2, {
        timeout: 30_000,
      });
      await expect(transcript.getByText(after, { exact: true })).toHaveCount(1);
      await expect(transcript.getByText(before, { exact: true })).toHaveCount(1);
      await expect(shown.getByTestId("task").filter({ hasText: label })).toBeVisible();
    },
  );
  expect(running(second), "the second process's engine, still running").toEqual([]);
});

test("#311: a first Windows chat keeps the sent file, approved edit and reply after reopening", async () => {
  test.skip(!WINDOWS, "the installed Windows app");
  const task = firstTask("Allow");
  await withCopy(task.dir, [], () => {}, task.send);
  await withCopy(task.dir, [], () => {}, task.reopen);
});

test("#311: denying the first edit on Windows leaves the file unchanged and tells the bot", async () => {
  test.skip(!WINDOWS, "the installed Windows app");
  const task = firstTask("Don't allow");
  await withCopy(task.dir, [], () => {}, task.send);
});

test("#5901: a long start keeps to the app's one window, then has a chat with every reply in it", async () => {
  test.setTimeout(150_000);
  // An engine that changes its record keeps closed for a while, longer than a start may take unsaid.
  expect(CLOSED_MS).toBeGreaterThan(SLOW_START_MS);
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "long-start-")),
  );
  let pending: { path: string; fd: number } | undefined;
  // Also release the reader if the copy never opens its debugging port.
  const releaseMigration = () => {
    if (!pending) return;
    const { path, fd } = pending;
    pending = undefined;
    try {
      rmSync(path);
    } finally {
      closeSync(fd);
    }
  };
  let port = 0;
  /** The titles of the app's pages, from Chromium itself: none of them is asked anything. */
  const titles = async () => {
    const listed = await fetch(`http://127.0.0.1:${port}/json/list`);
    const targets = (await listed.json()) as { type: string; title: string }[];
    return targets.filter(({ type }) => type === "page").map(({ title }) => title);
  };
  await withCopy(
    dir,
    [],
    (data) => {
      // An empty record from before the last migration, so this start is the first after an update.
      const home = join(data, "engine");
      mkdirSync(home, { mode: 0o700 });
      const record = new DatabaseSync(join(home, ENGINE_RECORD));
      try {
        migrateTo(record, SCHEMA_VERSION - 1);
      } finally {
        record.close();
      }
      // Hold this copy at its read of the previous migration attempt for longer than a start may take
      // unsaid.
      // Removing the pipe and closing the writer leaves it with no previous attempt.
      if (!WINDOWS) {
        const path = join(home, ATTEMPT_FILE);
        execFileSync("/usr/bin/mkfifo", [path]);
        pending = { path, fd: openSync(path, constants.O_RDWR | constants.O_NONBLOCK) };
      }
    },
    async (shown) => {
      await expect.poll(titles, { timeout: 20_000 }).toEqual(["Clawtrate"]);
      // By the window alone. `hello` here would give the page the state it has to be sent.
      await shown.getByTestId("plus").click();
      const dialog = shown.getByTestId("new-bot");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Wren");
      await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Checks notes.");
      await dialog
        .getByRole("radiogroup", { name: "Subscription" })
        .getByRole("radio", { name: /^Claude Code(,|$)/ })
        .click();
      await dialog.getByTestId("create").click();
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
      const composer = shown.getByTestId("composer-input");
      await composer.fill("Say hello");
      await composer.press("Enter");
      await expect(
        shown.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
      ).toHaveCount(1, { timeout: 30_000 });
    },
    async (opened) => {
      port = opened;
      try {
        await expect.poll(titles, { timeout: 20_000 }).toEqual(["Clawtrate"]);
        // The logo comes up in that window. It is no page, and neither is there one beside it.
        await sleep(SLOW_START_MS + 1_000);
        expect(await titles()).toEqual(["Clawtrate"]);
      } finally {
        releaseMigration();
      }
    },
  ).finally(releaseMigration);
});

test("#6134: a message's words and files are there after a quit and after a forced end, and go with it", async () => {
  test.skip(!WINDOWS, "a copy on macOS seals its data under a Keychain that is gone as it ends");
  test.setTimeout(240_000);
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "files-kept-")),
  );
  const folder = join(dir, "data", "waiting-files");
  const onDisk = () => (existsSync(folder) ? readdirSync(folder).length : 0);
  const name = `Tansy ${randomBytes(4).toString("hex")}`;
  const picture = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  const files = [
    { name: "image.png", mimeType: "image/png", buffer: picture },
    { name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("Rows one to four") },
  ];
  // Each says its size once it is saved. Until then it says "Saving…", and a close asks (#8763).
  const SAVED = [/image\.png\s*68 B/, /plan\.txt\s*16 B/];
  const open = async (shown: Page) => {
    await shown
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
      .click({ timeout: 30_000 });
  };
  const chips = (shown: Page) => shown.locator(".composer .attachments .chip");
  /**
   * What the page keeps, for a failure to say (#6853): how many entries there are, the name and
   * length of each of a draft, and the file chips. Never the words.
   */
  const kept = async (shown: Page) => ({
    ...(await shown.evaluate(() => {
      const names = Array.from(
        { length: localStorage.length },
        (_, at) => localStorage.key(at) ?? "",
      );
      const drafts = names.filter((name) => name.startsWith("clawtrate.draft"));
      const lengths = drafts.map((name) => [name, localStorage.getItem(name)?.length ?? null]);
      return { entries: names.length, drafts: Object.fromEntries(lengths) as object };
    })),
    chips: await chips(shown).allTextContents(),
  });
  let before: object | undefined;
  /** Opens the bot's chat, whose box holds `words` and both files, none said to be lost. */
  const whole = async (shown: Page, words: string) => {
    await open(shown);
    try {
      await expect(shown.getByTestId("composer-input")).toHaveValue(words);
      await expect(chips(shown)).toHaveText(SAVED, { timeout: STEP_MS });
      await expect(shown.locator(".composer .chip[data-tone=danger]")).toHaveCount(0);
      expect(onDisk()).toBe(2);
    } catch (error) {
      const now = await kept(shown).catch(String);
      console.log(`#6853 kept: ${JSON.stringify({ before, now, filesOnDisk: onDisk() })}`);
      throw error;
    }
  };
  await withCopy(
    dir,
    [],
    () => {},
    async (shown) => {
      await expect
        .poll(async () => (await hello(shown)).state.connection.gatewayId, { timeout: 30_000 })
        .not.toBeNull();
      await createBot(name, shown);
      await open(shown);
      await shown.getByTestId("composer-input").fill("Both of these");
      await shown.locator('.composer input[type="file"]').setInputFiles(files);
      await expect.poll(onDisk).toBe(2);
      await whole(shown, "Both of these");
      before = await kept(shown);
    },
  );
  await withCopy(
    dir,
    [],
    () => {},
    async (shown) => {
      await whole(shown, "Both of these");
      await shown.getByTestId("composer-input").fill("Both of these, today");
      before = await kept(shown);
      // What the page keeps is on the disk within seconds, with no quit to say so.
      await sleep(5_000);
    },
    undefined,
    true,
  );
  await withCopy(
    dir,
    [],
    () => {},
    async (shown) => {
      await whole(shown, "Both of these, today");
      await shown.getByTestId("composer-input").press("Enter");
      const transcript = shown.getByTestId("transcript");
      await expect(transcript.getByText("Both of these, today", { exact: true })).toHaveCount(1);
      await expect(transcript.getByText("plan.txt").first()).toBeVisible();
      await expect(chips(shown)).toHaveCount(0);
      await expect.poll(onDisk).toBe(0);
      // The chat shows the words before the engine has them. The reply says that their run began.
      await expect(
        transcript.getByText("Hello from the scripted bot.", { exact: true }),
      ).toHaveCount(1, { timeout: 30_000 });
    },
  );
});

test("#6853: a message's words and file outlive the browser's storage, and a sent one doesn't return with it", async () => {
  test.skip(!WINDOWS, "a copy on macOS seals its data under a Keychain that is gone as it ends");
  test.setTimeout(240_000);
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "words-kept-")),
  );
  const storage = join(dir, "data", "Local Storage");
  const before = join(dir, "storage-before");
  const name = `Tansy ${randomBytes(4).toString("hex")}`;
  const words = "Water the beds";
  const plan = {
    name: "plan.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Rows one to four"),
  };
  const open = async (shown: Page) => {
    await shown
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
      .click({ timeout: 30_000 });
  };
  const chips = (shown: Page) => shown.locator(".composer .attachments .chip");
  const thrownAway = () => {
    expect(existsSync(storage), "the browser's storage").toBe(true);
    cpSync(storage, before, { recursive: true });
    rmSync(storage, { recursive: true });
  };
  await withCopy(
    dir,
    [],
    () => {},
    async (shown) => {
      await expect
        .poll(async () => (await hello(shown)).state.connection.gatewayId, { timeout: 30_000 })
        .not.toBeNull();
      await createBot(name, shown);
      await open(shown);
      await shown.locator('.composer input[type="file"]').setInputFiles([plan]);
      // Its size takes the place of "Saving…" once it is saved. Until then a close asks (#8763).
      await expect(chips(shown)).toHaveText([/plan\.txt\s*16 B/], { timeout: STEP_MS });
      await shown.getByTestId("composer-input").fill(words);
    },
  );
  // As Chromium does with a storage it can't open.
  await withCopy(dir, [], thrownAway, async (shown) => {
    await open(shown);
    await expect(shown.getByTestId("composer-input")).toHaveValue(words);
    await expect(chips(shown)).toHaveText([/plan\.txt/]);
    await expect(shown.locator(".composer .chip[data-tone=danger]")).toHaveCount(0);
    // Nothing is left to show that it is the latest.
    await expect(shown.getByText("This may be an older copy.")).toBeVisible();
    await shown.getByTestId("composer-input").press("Enter");
    const transcript = shown.getByTestId("transcript");
    await expect(transcript.getByText(words, { exact: true })).toHaveCount(1);
    await expect(shown.getByTestId("composer-input")).toHaveValue("");
    await expect(chips(shown)).toHaveCount(0);
    // The chat shows the words before the engine has them, and quitting then puts them back in the
    // box. The reply says that they arrived.
    await expect(transcript.getByText("Hello from the scripted bot.", { exact: true })).toHaveCount(
      1,
      { timeout: 30_000 },
    );
  });
  // The old storage is back, with the message still in its box.
  const broughtBack = () => {
    rmSync(storage, { recursive: true });
    cpSync(before, storage, { recursive: true });
  };
  await withCopy(dir, [], broughtBack, async (shown) => {
    await open(shown);
    const transcript = shown.getByTestId("transcript");
    await expect(transcript.getByText(words, { exact: true })).toHaveCount(1);
    await expect(shown.getByTestId("composer-input")).toHaveValue("");
    await expect(chips(shown)).toHaveCount(0);
  });
});

test("#6863: the theme in use outlives the browser's storage", async () => {
  test.skip(!WINDOWS, "a copy on macOS seals its data under a Keychain that is gone as it ends");
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "theme-kept-")),
  );
  const storage = join(dir, "data", "Local Storage");
  const connected = (shown: Page) =>
    expect
      .poll(async () => (await hello(shown)).state.connection.gatewayId, { timeout: 30_000 })
      .not.toBeNull();
  await withCopy(
    dir,
    [],
    () => {},
    async (shown) => {
      await connected(shown);
      await shown.evaluate(() => localStorage.setItem("clawtrate.theme", "light"));
    },
  );
  const thrownAway = () => {
    expect(existsSync(storage), "the browser's storage").toBe(true);
    rmSync(storage, { recursive: true });
  };
  await withCopy(dir, [], thrownAway, async (shown) => {
    await connected(shown);
    const theme = await shown.evaluate(() => ({
      stored: localStorage.getItem("clawtrate.theme"),
      attribute: document.documentElement.dataset.theme,
    }));
    expect(theme).toEqual({ stored: "light", attribute: "light" });
  });
});

test("#3636: Dictate in a packaged Mac window keeps the draft on refusal, failure and cover", async () => {
  test.skip(process.platform !== "darwin", "Mac only");
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "dictate-")),
  );
  await withCopy(dir, ["--clawtrate-test-dictate"], () => {}, checkDictate);
});

test("#3636: Dictate left On is offered again after a relaunch, with no visit to Settings", async () => {
  test.skip(process.platform !== "darwin", "Mac only");
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "dictate-kept-")),
  );
  await withCopy(
    dir,
    ["--clawtrate-test-dictate"],
    (data) => writeFileSync(join(data, "dictate"), "on"),
    checkKeptDictate,
  );
});

test("#3665: a packaged Mac window shows no Call while calls are off; with them on and the speech helper, it does once its check passes, and only a press starts one", async () => {
  test.skip(process.platform !== "darwin", "Mac only");
  for (const [flags, check] of [
    [[], checkNoCall],
    [["--clawtrate-test-call"], CALLS ? checkCall : checkNoCall],
  ] as const) {
    const dir = realpathSync.native(
      mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "call-")),
    );
    await withCopy(dir, [...flags], () => {}, check);
  }
});

/**
 * Another launch, in its own sandbox, recorded and reaped even if the check fails. `check` gets
 * the copy's window and its PID. `starting` gets its debugging port as soon as it has one. It is quit
 * after `check`, or ended with no word (`forced`).
 */
async function withCopy(
  dir: string,
  copyFlags: string[],
  prepare: (data: string) => void,
  check: (page: Page, pid: number) => Promise<void>,
  starting?: (port: number) => Promise<void>,
  forced = false,
) {
  // macOS and Linux keep a sandboxed app's data in its sandbox's folder, so the copy
  // gets a sandbox of its own, as the Keychain check's launches do. Windows reads no
  // sandbox and keeps its data in the folder the launch names, so the copy names
  // one under `dir` and passes the run's sandbox, as the second launch does. A
  // later copy in the same `dir` opens the data the one before it left.
  let data = join(dir, "data");
  let sandbox = SANDBOX;
  if (WINDOWS) mkdirSync(data, { recursive: true });
  else {
    const own = writeSandbox({ instance: INSTANCE, parent: dir });
    data = realpathSync.native(own.appData);
    sandbox = own.file;
  }
  prepare(data);
  // Chromium leaves its port file at a quit, and a folder opened again would name the copy
  // before's port until this one writes its own: only a file this copy writes is read.
  rmSync(join(data, "DevToolsActivePort"), { force: true });
  const place = launchPlace(dir);
  let copy: ChildProcess;
  if (WINDOWS) {
    // Windows keeps no run record. Node puts the copy in a job object that
    // Windows closes when this worker exits, so the copy ends with it.
    copy = spawn(packagedExecutable(APP), [...launchArgs(data, sandbox, CHECKOUT), ...copyFlags], {
      cwd: place.cwd,
      env: place.env,
      stdio: "ignore",
    });
  } else {
    // Gated until the run record names it, so the run's cleanup stops it even if this test cannot.
    const gated = gatedSpawn(
      spawn,
      packagedExecutable(APP),
      [...launchArgs(data, sandbox, CHECKOUT), ...copyFlags],
      { cwd: place.cwd, env: place.env, stdio: "ignore" },
    );
    copy = gated.child;
    // Until the record names it, a failure aborts the gate, so the copy never starts.
    try {
      const found = processIdentity(copy.pid!);
      if (found.state !== "alive") throw new Error("could not record the copy's process");
      recordSuccessor(RECORD, { pid: copy.pid!, identity: found.identity });
    } catch (error) {
      gated.abort();
      throw error;
    }
    gated.release();
  }
  // A copy that cannot start emits `error` and may never emit `exit`: either ends the wait.
  const exited = new Promise((resolve) => {
    copy.once("exit", resolve);
    copy.once("error", resolve);
  });
  let view: Browser | undefined;
  let left: number[];
  // On Linux, the copy and every process under it as its quit begins: Chromium's zygotes don't
  // name the data folder, so only this finds them.
  let tree: TreeProcess[] = [];
  try {
    const port = await debuggingPort(data, copy);
    await starting?.(port);
    view = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const shown = await ownWindow(view, () => exitOf(copy));
    // A press or a typed word that never lands fails by itself and names its step. Without this
    // it waits out the whole test, whose report then says only that its time was up.
    shown.setDefaultTimeout(STEP_MS);
    // The copy is on an engine of its own, in its own data folder.
    await expect(shown.getByTestId("bot-list")).toBeVisible({ timeout: 30_000 });
    // The page is ready a moment before its window is shown. Nobody can press anything in it until
    // then, so no check does, and Windows refuses the close message below until then too.
    if (WINDOWS)
      await expect
        .poll(() => mainWindowTitle(copy.pid!), {
          message: "the copy's window is shown",
          timeout: 20_000,
        })
        .toBe("Clawtrate");
    await check(shown, copy.pid!);
    if (LINUX) tree = processTree(copy.pid!);
    // With `forced` it is ended below, as a person's Force Quit does.
    if (!forced) {
      if (WINDOWS) await runsEnded(async () => (await hello(shown)).state);
      const quit = await quitWithin(
        () => {
          if (WINDOWS) expect(askToClose(copy.pid!), "asking the copy to close").toBeNull();
          else copy.kill("SIGTERM");
        },
        () => exited,
        async () => view?.close(),
        15_000,
      );
      const why = quit || !WINDOWS ? "" : `: ${openQuestion(copy.pid!)}`;
      expect(quit, `the copy quits within 15 seconds${why}`).toBe(true);
      expect(copy.exitCode, "the copy's exit code").toBe(0);
    }
  } finally {
    // Whatever is left is ended by PID: nothing outlives the test.
    if (copy.exitCode === null && copy.signalCode === null) {
      // Only the copy: on Windows this ends its process alone, not its tree.
      copy.kill("SIGKILL");
      // Bounded: a copy that could not be ended never exits. The list below names it.
      await Promise.race([exited, sleep(10_000)]);
    }
    // Its helpers end by themselves once it has. Any left fail the test, listed
    // but not ended: only the copy was started here.
    const running = () => [...new Set([...processesUsing(data), ...stillRunning(tree)])];
    for (let i = 0; i < 50 && running().length > 0; i += 1) await sleep(200);
    left = running();
  }
  expect(left, "the copy's processes end within 10 seconds of it").toEqual([]);
}
