// The Windows upgrade trial's first-window probe (e2e-packaged/windows-beta/first-window.ts), run
// natively as the trial runs it: its script in Windows PowerShell 5.1, against real Electron
// windows of this file's own. Each window shows a page this file writes, either the rows the trial
// presses, shaped as the app's rail renders them, or something wrong. The probe must read the page
// through UI Automation by the window's process ID alone, press its rows, find the lock Electron
// holds on the data folder, and fail a window that shows no bot, sits on a folder no app holds or
// another app holds, or has an error dialog open, beside it, owned by it or in its page. No
// installer, signing key, feed or network is used, and nothing presses a key or moves the mouse: a
// press is UI Automation's Invoke, or Expand on a row that also opens a menu, on a button in the
// page, or a click message to a message box of this file's own.
//
// It opens windows on the desktop, so it runs only on a disposable GitHub-hosted Windows runner,
// and only when CLAWTRATE_WINDOWS_TRIAL_NATIVE_TESTS=1 asks for it. The variable also makes another
// machine or a missing Electron binary fail the check instead of skipping it. Every folder Electron
// is given is inside one this file makes and removes, the folders a start of Electron or the app
// would use in the runner account's own application data must stay as they were, and the only
// processes stopped are the ones this file started, with their helpers, while Node still holds
// each open so its ID names it alone.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { powershellAsync, stoppable } from "../../../e2e-packaged/windows-beta/app.ts";
import {
  followRestart,
  lookScript,
  lookUntil,
  ordinaryProfile,
  parseLook,
  parseQuestions,
  pressScript,
  questionsScript,
  row,
  shows,
  summary,
  walkWindow,
  type Asked,
  type Asker,
  type Look,
  type Press,
  type Seen,
} from "../../../e2e-packaged/windows-beta/first-window.ts";
import { PRODUCT_NAME } from "../src/main/identity.ts";

const DESKTOP = resolve(import.meta.dirname, "..");
const PREFIX = "clawtrate-first-window-";

/** The development Electron binary, read from its package: requiring the package would fetch it. */
function electronBinary(): string | null {
  try {
    const dir = dirname(
      createRequire(join(DESKTOP, "package.json")).resolve("electron/package.json"),
    );
    const path = join(dir, "dist", readFileSync(join(dir, "path.txt"), "utf8").trim());
    return existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

const OPT_IN = process.env.CLAWTRATE_WINDOWS_TRIAL_NATIVE_TESTS === "1";
/** A GitHub-hosted Windows runner: a machine made for one job and thrown away after it. */
const HOSTED =
  process.platform === "win32" &&
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted";
const electron = OPT_IN && HOSTED ? electronBinary() : null;

// A runner's first Windows PowerShell can take far longer to start than the next ones: over 15 s
// once, where 2 s are usual (#6956). `powershellAsync` gives it two minutes and then says why it
// failed, so this limit is past that one.
const FIRST_START_MS = 130_000;
/** From here the start is printed, so a slow run says how slow. */
const SLOW_START_MS = 10_000;

it.runIf(OPT_IN)(
  "#4005: the first window's native checks run on a disposable GitHub-hosted Windows runner, in Windows PowerShell 5.1, with the development Electron",
  { timeout: FIRST_START_MS },
  async () => {
    expect(process.platform).toBe("win32");
    expect(process.env.GITHUB_ACTIONS).toBe("true");
    expect(process.env.RUNNER_ENVIRONMENT).toBe("github-hosted");
    expect(electron).not.toBeNull();
    // The PowerShell the trial runs its probe in.
    const began = Date.now();
    try {
      expect(
        await powershellAsync(
          "'{0}.{1} {2}' -f $PSVersionTable.PSVersion.Major, $PSVersionTable.PSVersion.Minor, $PSVersionTable.PSEdition",
        ),
      ).toBe("5.1 Desktop");
    } finally {
      const took = Date.now() - began;
      if (took > SLOW_START_MS) console.log(`Windows PowerShell's first run took ${took} ms.`);
    }
  },
);

/** The names the trial gives its bot, its second task and the reply that task holds (trial.ts). */
const BOT = "Fern";
const TASK = "Trial";
const HELLO = "Hello from the scripted bot.";
/** The title of the app's dialog when its engine can't start (src/engine/process.ts). */
const DIALOG = "Clawtrate couldn't start";

/** A page of the window's own. A press on a button with `data-shows` unhides the element it names. */
const page = (body: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${PRODUCT_NAME}</title></head>
<body>
${body}
<script>
  for (const button of document.querySelectorAll("[data-shows]"))
    button.addEventListener("click", () => {
      document.getElementById(button.dataset.shows).hidden = false;
    });
</script>
</body>
</html>
`;

// A bot and its tasks as the rail renders them while the engine is there (packages/ui/src/Rail.tsx):
// each row a button named by its label that also opens a menu. The tasks show only after a press on
// the bot, and the messages only after a press on the task, so a step passes only when its press
// reached the page.
const RAIL = page(`
<ul aria-label="Bots">
  <li><button type="button" aria-haspopup="menu" aria-label="${BOT}, idle" data-shows="tasks">${BOT}</button></li>
</ul>
<ul id="tasks" aria-label="${BOT}'s tasks" hidden>
  <li><button type="button" aria-haspopup="menu" aria-label="Main">Main</button></li>
  <li><button type="button" aria-haspopup="menu" aria-label="${TASK}" data-shows="messages">${TASK}</button></li>
</ul>
<main id="messages" hidden>
  <p>Say hello</p>
  <p>${HELLO}</p>
</main>`);
/** What a start on an empty data folder, or on another one, shows: no bot. */
const EMPTY = page(
  `<main><h1>Make your first bot</h1><button type="button">New bot</button></main>`,
);
/** The rail with a dialog open in the page, as the app draws one (role="alertdialog"). */
const IN_PAGE_DIALOG = RAIL.replace(
  "</main>",
  `</main>\n<div role="alertdialog" aria-modal="true" aria-label="Something went wrong"><p>Open Clawtrate again.</p></div>`,
);
/** A plain button, which opens no menu, under a heading that tells one app's page from another's. */
const plain = (heading: string) =>
  page(
    `<h1>${heading}</h1><button type="button" data-shows="more">Show more</button><p id="more" hidden>More shown</p>`,
  );

// Electron's main script: the data folder and its lock as the app takes them, one window showing
// the page, on one half of the screen when the job asks, and a dialog when the job asks. It says it
// is ready, with where its window is, or why it failed, in a file.
const MAIN = String.raw`
const { app, BrowserWindow, dialog, screen } = require("electron");
const { readFileSync, renameSync, writeFileSync } = require("node:fs");
const job = JSON.parse(readFileSync(process.argv[process.argv.length - 1], "utf8"));
let told = false;
function tell(outcome) {
  if (told) return;
  told = true;
  writeFileSync(job.ready + ".part", JSON.stringify(outcome));
  renameSync(job.ready + ".part", job.ready);
}
// Electron shows an uncaught error in a dialog of its own unless the app handles it.
function failed(error) {
  try {
    tell({ failed: String((error && error.stack) || error) });
  } finally {
    app.exit(1);
  }
}
process.on("uncaughtException", failed);
process.on("unhandledRejection", failed);
// Electron centres a window it isn't told where to put, so a second one would cover the first
// whole, and Chromium takes a covered window's page out of UI Automation's tree.
function half(side) {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.floor(area.width / 2);
  return { x: area.x + (side === "right" ? width : 0), y: area.y, width, height: area.height };
}
async function show() {
  const win = new BrowserWindow({
    title: job.title,
    ...(job.side ? half(job.side) : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadFile(job.page);
  if (job.dialog && job.dialog.buttons) {
    // The options the app asks with on Windows (showWindowsQuit in src/main/index.ts).
    const ids = { defaultId: 1, cancelId: 1, noLink: true, signal: new AbortController().signal };
    void dialog.showMessageBox(win, { ...job.dialog, ...ids }).then(({ response }) => {
      writeFileSync(job.answer, String(response));
      app.quit();
    });
  } else if (job.dialog) {
    const box = {
      type: "error",
      title: job.dialog.title,
      message: job.dialog.title,
      detail: "Open Clawtrate again.",
      buttons: ["OK"],
    };
    void (job.dialog.owned ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box));
  }
  tell({ pid: process.pid, bounds: win.getBounds() });
}
try {
  app.setPath("appData", job.appData);
  app.setPath("userData", job.userData);
  app.setPath("crashDumps", job.crashDumps);
  app.disableHardwareAcceleration();
  // The app's own lock on its data folder (src/main/index.ts), which the probe looks for.
  if (!app.requestSingleInstanceLock()) throw new Error("another process holds this data folder");
  app.whenReady().then(show).catch(failed);
} catch (error) {
  failed(error);
}
`;

/** An error the window's process shows, or a question whose answer it writes down before it quits. */
type Dialog =
  | { owned: boolean; title: string }
  | { message: string; detail?: string; buttons: string[] };
type Bounds = { x: number; y: number; width: number; height: number };

interface App {
  pid: number;
  /** The data folder it holds: where a person's own start of the app keeps its data. */
  profile: string;
  /** Where its window is on the screen. */
  bounds: Bounds;
  child: ChildProcess;
  /** The file that holds the number of the button its question was answered with. */
  answer: string;
}

describe.skipIf(!electron)("the first window's probe against real Electron windows", () => {
  let root: string;
  /** Each running Electron and its end, so one left by a failure is stopped by its handle. */
  const running: { child: ChildProcess; ended: Promise<void> }[] = [];

  /** The folders a start of Electron or the app would use in the runner account's own data. */
  const accountFolders = () =>
    [ordinaryProfile(process.env.APPDATA!), join(process.env.APPDATA!, "Electron")].map(
      (dir) => [dir, existsSync(dir) ? readdirSync(dir).sort() : null] as const,
    );
  let account: ReturnType<typeof accountFolders>;

  beforeAll(() => {
    account = accountFolders();
    root = mkdtempSync(join(tmpdir(), PREFIX));
    writeFileSync(join(root, "main.cjs"), MAIN);
  });

  // Each Electron this file started, with its helpers, by its ID while Node still holds it open.
  afterEach(async () => {
    for (const { child, ended } of running.splice(0)) {
      if (stoppable(child))
        spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      await Promise.race([ended, sleep(30_000, undefined, { ref: false })]);
      expect(stoppable(child), "an Electron this file started is still running").toBe(false);
    }
  }, 60_000);

  afterAll(() => {
    // A helper of a stopped Electron can hold a file a moment longer: Node retries the removal.
    if (root) rmSync(root, { recursive: true, maxRetries: 20, retryDelay: 500 });
  }, 60_000);

  /**
   * Starts Electron on a data folder of its own in `name`, showing `body`, in the middle of the
   * screen or on one half of it; waits for its window.
   */
  async function start(
    name: string,
    body: string,
    dialog: Dialog | null = null,
    side: "left" | "right" | null = null,
  ): Promise<App> {
    const dir = join(root, name);
    const home = join(dir, "home");
    const appData = join(dir, "app-data");
    const job = {
      appData,
      userData: ordinaryProfile(appData),
      crashDumps: join(dir, "crash-dumps"),
      page: join(dir, "page.html"),
      ready: join(dir, "ready.json"),
      answer: join(dir, "answer.txt"),
      title: PRODUCT_NAME,
      dialog,
      side,
    };
    // Only what Windows needs, with the account's folders inside this run's.
    const env = {
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      TEMP: join(dir, "temp"),
      TMP: join(dir, "temp"),
    };
    for (const each of [job.userData, job.crashDumps, env.APPDATA, env.LOCALAPPDATA, env.TEMP])
      mkdirSync(each, { recursive: true });
    writeFileSync(job.page, body);
    writeFileSync(join(dir, "job.json"), JSON.stringify(job));
    const child = spawn(electron!, [join(root, "main.cjs"), join(dir, "job.json")], {
      cwd: dir,
      env,
      stdio: "ignore",
    });
    let failure = null as Error | null;
    const ended = new Promise<void>((done) => {
      child.once("error", (error) => {
        failure = error;
        done();
      });
      child.once("exit", () => done());
    });
    running.push({ child, ended });
    const deadline = Date.now() + 60_000;
    while (!existsSync(job.ready)) {
      if (failure !== null || child.exitCode !== null || child.signalCode !== null)
        throw new Error(`Electron ended before its window was ready: ${failure ?? child.exitCode}`);
      if (Date.now() > deadline) throw new Error("Electron's window was not ready within a minute");
      await sleep(250);
    }
    const ready = JSON.parse(readFileSync(job.ready, "utf8")) as {
      pid?: number;
      bounds?: Bounds;
      failed?: string;
    };
    expect(ready.failed, "Electron's main script").toBeUndefined();
    // The process the probe reads is the one this file started.
    expect(ready.pid).toBe(child.pid);
    const { userData: profile, answer } = job;
    return { pid: ready.pid!, profile, bounds: ready.bounds!, child, answer };
  }

  /** One look at `app`'s window and at the data folder `profile`, as the trial takes it. */
  const look =
    (app: App, profile = app.profile) =>
    async (press?: RegExp): Promise<Look> =>
      parseLook(await powershellAsync(lookScript(app.pid, profile, press)));

  /** Looks at `app`'s window until `done` holds, for at most a minute. */
  async function until(app: App, what: string, done: (seen: Look) => boolean): Promise<Look> {
    const last = await lookUntil(look(app), 60_000, done);
    if ("error" in last || !done(last))
      throw new Error(`${what}: ${JSON.stringify(summary(last))}`);
    return last;
  }

  /** The trial's walk of `app`'s window, which waits up to `show` for the bot. */
  const walk = (app: App, profile = app.profile, show = 20_000) =>
    walkWindow({
      which: "the window",
      look: look(app, profile),
      bot: BOT,
      task: TASK,
      reply: HELLO,
      busy: null,
      limits: { show, press: 30_000 },
    });
  const failing = (seen: Seen[]) => seen.filter((each) => !each.ok).map((each) => each.what);
  const said = (seen: Seen[]) => JSON.stringify(seen, null, 1);

  const ONE_WINDOW = "the window is the app's one window, answering";
  const HELD = "the window is on the data folder the upgrade began with";
  const SHOWS_BOT = `the window shows ${BOT}, made before the update`;

  it(
    "#4005: walks a real window as the trial does: one window on the folder it holds, the bot, a press to its task and one to its messages",
    { timeout: 240_000 },
    async () => {
      const app = await start("rail", RAIL);
      const seen = await walk(app, app.profile, 90_000);
      expect(
        seen.map((each) => [each.what, each.ok]),
        said(seen),
      ).toEqual([
        [ONE_WINDOW, true],
        [HELD, true],
        [SHOWS_BOT, true],
        [`the window answers a press on ${BOT} with its task ${TASK}`, true],
        [`the window answers a press on ${TASK} with its messages`, true],
      ]);
      // The task was hidden until the press on the bot: the press reached the page.
      expect((seen[2]!.seen as { names: string[] }).names).not.toContain(TASK);
    },
  );

  it(
    "#4005: reads and presses only the window of the process it is given, not another Electron app's with the same title",
    { timeout: 240_000 },
    async () => {
      // Side by side, both open and neither covering the other.
      const first = await start("first", plain("First app"), null, "left");
      const second = await start("second", plain("Second app"), null, "right");
      expect(first.bounds.width).toBeGreaterThan(0);
      expect(first.bounds.x + first.bounds.width).toBeLessThanOrEqual(second.bounds.x);
      await until(first, "the first app's page", (seen) => seen.names.includes("First app"));
      await until(second, "the second app's page", (seen) => seen.names.includes("Second app"));
      expect((await look(second)(/^Show more$/)).pressed).toBe("Show more");
      await until(second, "the second app's answer", (seen) => seen.names.includes("More shown"));
      const other = await look(first)();
      expect(other.windows).toEqual([
        { className: expect.stringMatching(/^Chrome_WidgetWin_\d+$/), name: PRODUCT_NAME },
      ]);
      expect(other.held).toBe(true);
      expect(other.names).toContain("Show more");
      expect(other.names).not.toContain("Second app");
      expect(other.names).not.toContain("More shown");
    },
  );

  it(
    "#4005: fails a window that shows no bot, having read its page",
    { timeout: 240_000 },
    async () => {
      const app = await start("empty", EMPTY);
      await until(app, "the page", (seen) => seen.names.includes("Make your first bot"));
      const seen = await walk(app);
      expect(failing(seen), said(seen)).toEqual([SHOWS_BOT]);
      expect(seen).toHaveLength(3);
    },
  );

  it(
    "#4005: fails a window on a data folder no running app holds, even with a lock file in it",
    { timeout: 240_000 },
    async () => {
      const app = await start("held", RAIL);
      // The lock Electron holds on the window's own folder, while the probe reads the bot.
      await until(app, "the bot on its own folder", (seen) => seen.held && shows(seen, row(BOT)));
      const elsewhere = ordinaryProfile(join(root, "elsewhere"));
      expect((await look(app, elsewhere)()).held).toBe(false);
      // A lock file no process holds open, as a copied or restored folder can have.
      mkdirSync(elsewhere, { recursive: true });
      writeFileSync(join(elsewhere, "lockfile"), "");
      const seen = await walk(app, elsewhere);
      expect(failing(seen), said(seen)).toEqual([HELD]);
      expect(seen).toHaveLength(3);
      // The probe only opened it to look.
      expect(existsSync(join(elsewhere, "lockfile"))).toBe(true);
      // Another app's folder, which that app holds: the window's app must hold it alone.
      const other = await start("held-by-other", EMPTY);
      const theirs = await look(app, other.profile)();
      expect(theirs.holders).toEqual([other.pid]);
      expect(theirs.held).toBe(false);
      expect((await look(other)()).held).toBe(true);
    },
  );

  it(
    "#4005: fails a window while the error dialog of a start that failed, one it owns, or one in its page, is open",
    { timeout: 480_000 },
    async () => {
      // As the app shows it when it can't start.
      const app = await start("dialog", RAIL, { owned: false, title: DIALOG });
      await until(app, "the dialog", (seen) =>
        seen.windows.some((each) => each.className === "#32770"),
      );
      const failed = await walk(app);
      expect(failing(failed), said(failed)).toEqual([ONE_WINDOW, SHOWS_BOT]);
      expect((failed[0]!.seen as { fault: string }).fault).toBe("a dialog is open");
      const owned = await start("owned-dialog", RAIL, { owned: true, title: DIALOG });
      // UI Automation may list a dialog a window owns beside that window or under it: the probe
      // must see it either way, as that process's.
      const shown = await until(
        owned,
        "the dialog it owns",
        (seen) =>
          seen.windows.some((each) => each.className === "#32770") ||
          (seen.dialogs ?? []).some((each) => each.kind === "window"),
      );
      expect(shown.dialogs ?? [], "only this process's windows").not.toContainEqual(
        expect.objectContaining({ kind: "other" }),
      );
      const seen = await walk(owned);
      expect(failing(seen), said(seen)).toEqual([ONE_WINDOW, SHOWS_BOT]);
      expect((seen[0]!.seen as { fault: string }).fault).toBe("a dialog is open");
      // A dialog the page draws, with the bot's row beside it.
      const drawn = await start("page-dialog", IN_PAGE_DIALOG);
      await until(drawn, "the page's dialog", (seen) =>
        (seen.dialogs ?? []).some((each) => each.kind === "page"),
      );
      const inPage = await walk(drawn);
      expect(failing(inPage), said(inPage)).toEqual([ONE_WINDOW, SHOWS_BOT]);
      expect((inPage[0]!.seen as { fault: string }).fault).toBe("a dialog is open");
    },
  );

  it(
    "#8609: reads a question like the one before a restart, presses Quit and stop in it alone, and the app gets that answer and quits",
    { timeout: 360_000 },
    async () => {
      const message = `${BOT} is still working. Quit and stop it?`;
      const buttons = ["Quit and stop", "Cancel"];
      const question = { message, detail: "", press: buttons[0]!, stay: buttons[1]! };
      const named = async ({ pid }: App): Promise<Asker> => {
        const said = await powershellAsync(
          `$p = Get-Process -Id ${pid}; [string]$p.StartTime.ToUniversalTime().Ticks; $p.Path`,
        );
        const [started, exe] = said.split(/\r?\n/);
        return { pid, started: started!, exe: exe! };
      };
      const read = async (asker: Asker, ms?: number) =>
        parseQuestions(await powershellAsync(questionsScript(asker), ms));
      const press = async (asker: Asker, asked: Asked, button: number, ms?: number) =>
        (await powershellAsync(pressScript(asker, asked, button), ms)) as Press;
      const follow = (app: App, asker: Asker) =>
        followRestart({
          version: "9.9.9",
          because: `${BOT} was working`,
          question,
          look: (ms) => read(asker, ms),
          press: (asked, button, ms) => press(asker, asked, button, ms),
          quit: () => !stoppable(app.child),
          limits: { ask: 60_000, quit: 60_000 },
        });

      // The same question with a warning under it is another one.
      const detail = "Quitting now will lose 1 unsent attachment.";
      const warns = await start("warning", RAIL, { message, detail, buttons });
      const warner = await named(warns);
      const refused = await follow(warns, warner);
      const said = JSON.stringify(refused, null, 1);
      expect(refused, said).toMatchObject({ ok: false, seen: { presses: [] } });
      expect(refused.what, said).toContain(detail);
      const [warning] = await read(warner);
      expect(warning).toMatchObject({
        whole: true,
        texts: [
          { id: "MainInstruction", text: message },
          { id: "ContentText", text: detail },
        ],
      });
      // Nor is it pressed as the question it was read as, or for a process with another start.
      const id = warning!.buttons.find(({ name }) => name === question.press)!.id;
      const before = { ...warning!, texts: [{ id: "ContentText", text: message }] };
      expect(await press(warner, before, id)).toBe("changed");
      await expect(press({ ...warner, started: "638" }, warning!, id)).rejects.toThrow("is gone");
      expect(stoppable(warns.child)).toBe(true);
      expect(existsSync(warns.answer)).toBe(false);

      const app = await start("question", RAIL, { message, buttons });
      const restarted = await follow(app, await named(app));
      expect(restarted, JSON.stringify(restarted, null, 1)).toMatchObject({
        ok: true,
        seen: { presses: ["sent"] },
      });
      expect(readFileSync(app.answer, "utf8")).toBe("0");
    },
  );

  it("#4005: leaves the runner account's own data folders for Electron and the app as they were", () => {
    expect(accountFolders()).toEqual(account);
  });
});
