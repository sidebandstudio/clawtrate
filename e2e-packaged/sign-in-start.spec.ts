// The installed app on a real Windows account (#5665): the entry it adds to the account's own startup
// list, and what the command in that entry does. Windows' start itself is not here: no run can sign
// a person out and in again.
//
// A person's own start keeps the account's ordinary data folder and startup list, so this runs only
// on a disposable GitHub-hosted Windows runner, against the app its installer put in the runner's
// temporary folder, and only when neither the folder nor an entry is there before it. The bot and its
// chat are made first in a start with a debugging port, whose engine runs the scripted agent. The
// starts after that are a person's: nothing drives them and nothing is sent there. They are read from
// outside, as the upgrade trial reads them (windows-beta/).
import { chromium, expect, test, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { APP_ID } from "../apps/desktop/src/main/identity.ts";
import {
  SIGN_IN_MARK,
  signInCommand,
  STARTUP_KEYS,
} from "../apps/desktop/src/main/sign-in-start.ts";
import {
  ending,
  iconHostScript,
  launch,
  mainsScript,
  parseMains,
  powershell,
  powershellAsync,
  present,
  runnerRefusal,
  stop,
  stoppable,
  stopScript,
  until,
  type Main,
  type Running,
} from "./windows-beta/app.ts";
import {
  lookScript,
  ordinaryProfile,
  parseLook,
  walkWindow,
  withoutMarkers,
} from "./windows-beta/first-window.ts";
import { windowsShown } from "./windows.ts";

test.skip(
  process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true",
  "it changes the account's own startup list: only on GitHub's disposable Windows runner",
);
test.describe.configure({ mode: "serial", retries: 0, timeout: 420_000 });

const APP = process.env.CLAWTRATE_PACKAGED_APP ?? "";
const EXE = join(APP, "Clawtrate.exe");
const PROFILE = ordinaryProfile(process.env.APPDATA ?? "");
const MARK = join(PROFILE, SIGN_IN_MARK);
const BOT = "Linnet";
const TASK = "Before the sign-in";
const ASKED = "Say hello before the sign-in";
const REPLY = "Hello from the scripted bot.";

/** Whether nothing of a person's was there before: only then is anything started or removed. */
let fresh = false;
/** Every start of this file's own, each ended at the end by its own handle if it still runs. */
const started: ChildProcess[] = [];

/** Clawtrate's value in the account's own startup list, as Windows' own tool reads it, or null. */
function entry(): string | null {
  const read = spawnSync("reg", ["query", `HKCU\\${STARTUP_KEYS.run}`, "/v", APP_ID], {
    encoding: "utf8",
  });
  return read.status === 0 ? (/\sREG_SZ\s+(.*?)\r?$/m.exec(read.stdout)?.[1] ?? "") : null;
}

/** Starts `command` as Windows or a person does: no mark of an automated run, and no debugging port. */
function start(command: string, args: string[] = []): ChildProcess {
  const env = Object.fromEntries(
    Object.entries(withoutMarkers(process.env)).filter(([name]) => !/^CLAWTRATE_/i.test(name)),
  );
  const child = spawn(command, args, { cwd: process.env.USERPROFILE, env, stdio: "ignore" });
  child.on("error", () => {});
  started.push(child);
  return child;
}

/** `child` as Windows names it: its process ID and its start time. */
const mainOf = (child: ChildProcess): Promise<Main> =>
  until("the app's process", 60_000, async () => {
    expect(stoppable(child), "the app still runs").toBe(true);
    const mains = parseMains(await powershellAsync(mainsScript(EXE)));
    return mains.find((each) => each.pid === child.pid && each.started !== "") ?? null;
  });

/** Ends `child` as Windows ends it at a sign-out: asked, it lets the session end, and is gone. */
async function signOut(child: ChildProcess) {
  expect(powershell(stopScript(await mainOf(child), EXE, "sign-out")), "told of a sign-out").toBe(
    "asked",
  );
  expect(await ending(child, 30_000), "how it ended at the sign-out").not.toBeNull();
}

/** A start with a debugging port on the ordinary data folder, for `use`, and then its end. */
async function driven<T>(use: (page: Page) => Promise<T>): Promise<T> {
  let running: Running | undefined;
  try {
    running = await launch(APP, PROFILE, withoutMarkers(process.env));
    started.push(running.child);
    const port = readFileSync(join(PROFILE, "DevToolsActivePort"), "utf8").split("\n")[0]!;
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    try {
      const page = await until("the window's page", 60_000, () => {
        const pages = browser.contexts().flatMap((context) => context.pages());
        return pages.find((each) => !/^(devtools|data):/u.test(each.url())) ?? null;
      });
      await expect(page.getByTestId("bot-list")).toBeVisible({ timeout: 60_000 });
      return await use(page);
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    if (running) {
      stop(running);
      expect(await ending(running.child, 30_000), "how the driven start ended").not.toBeNull();
      // Its engine and helpers end with it, but a moment later: the next start needs their files.
      await sleep(2_000);
    }
  }
}

type Host = {
  hello(): Promise<{ state: ClawtrateState }>;
  send(command: object): Promise<unknown>;
};
const hello = (page: Page) =>
  page.evaluate(() => (window as unknown as { clawtrateHost: Host }).clawtrateHost.hello());
const send = (page: Page, command: object) =>
  page.evaluate(
    (each) => (window as unknown as { clawtrateHost: Host }).clawtrateHost.send(each),
    command,
  );

/** What the engine keeps: its own identity, its bots, and the bot's tasks. */
async function kept(page: Page) {
  const { state } = await hello(page);
  const bot = state.bots.find(({ name }) => name === BOT);
  return {
    engine: state.connection.gatewayId,
    bots: state.bots.map(({ id, name }) => `${id} ${name}`).sort(),
    tasks: (bot ? (state.tasksByBot[bot.id] ?? []) : []).map(({ key }) => key).sort(),
  };
}

async function openTask(page: Page) {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
    .click();
  const task = page
    .getByRole("list", { name: `${BOT}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: TASK });
  await task.click();
  // Open before anything is written: the main task's own field is there until then.
  await expect(task).toHaveAttribute("aria-current", "true", { timeout: 30_000 });
}

let before!: Awaited<ReturnType<typeof kept>>;
/** The command Windows starts at sign-in, as the first check found it in the startup list. */
let command = "";
let hidden!: ChildProcess;

test.afterAll(async () => {
  if (!fresh) return;
  for (const child of started) {
    if (stoppable(child))
      spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    await ending(child, 30_000);
  }
  spawnSync("reg", ["delete", `HKCU\\${STARTUP_KEYS.run}`, "/v", APP_ID, "/f"]);
  rmSync(PROFILE, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
});

test("#5665: the installed app, opened by its person once a bot lives here, adds the entry that starts it at sign-in", async () => {
  expect(runnerRefusal(process.platform, process.env, [APP]), "this computer").toBeNull();
  expect(existsSync(EXE), "the installed app").toBe(true);
  expect(present(PROFILE), "an ordinary data folder before the check").toBe(false);
  expect(entry(), "an entry at sign-in before the check").toBeNull();
  fresh = true;

  before = await driven(async (page) => {
    await expect
      .poll(async () => (await hello(page)).state.connection.gatewayId, { timeout: 60_000 })
      .not.toBeNull();
    const { gatewayId, target } = (await hello(page)).state.connection;
    const { botId } = (await send(page, {
      ...{ type: "createBot", name: BOT, avatar: null, account: null, effort: null },
      ...{ provider: "codex", model: "gpt-5", job: "Keeps the sign-in check company." },
      stamp: { gatewayId, target },
    })) as { botId: string };
    await expect
      .poll(async () => (await hello(page)).state.tasksByBot[botId]?.some((task) => task.isMain), {
        timeout: 30_000,
      })
      .toBe(true);
    await send(page, { type: "newTask", botId, label: TASK });
    await openTask(page);
    const composer = page.getByTestId("composer-input");
    await composer.fill(ASKED);
    await composer.press("Enter");
    await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toHaveCount(1, {
      timeout: 60_000,
    });
    await expect
      .poll(async () => (await hello(page)).state.tasksByBot[botId]!.map(({ status }) => status), {
        timeout: 30_000,
      })
      .toContain("done");
    return kept(page);
  });
  expect(before.tasks).toHaveLength(2);
  // A driven start is not a person's: it adds nothing.
  expect(entry(), "an entry after a driven start").toBeNull();

  const opened = start(EXE);
  await expect.poll(entry, { timeout: 180_000 }).toBe(signInCommand(APP));
  await expect
    .poll(() => (existsSync(MARK) ? readFileSync(MARK, "utf8") : null), { timeout: 30_000 })
    .toBe("added");
  await signOut(opened);
  command = entry() ?? "";
  expect(command, "the entry after the sign-out").toBe(signInCommand(APP));
});

test("#5665: the command in that entry, run by hand, opens no window and runs on beside the clock", async () => {
  // Taken apart as Windows does: the program between the quotes, then its one switch.
  const [, program, given] = /^"([^"]+)" (\S+)$/.exec(command) ?? [];
  expect(program?.toLowerCase(), "the program Windows starts").toBe(EXE.toLowerCase());
  hidden = start(program!, [given!]);
  const main = await mainOf(hidden);
  // Its icon comes once its engine has started, where a person's start has had its window for long.
  await until("the app's icon beside the clock", 180_000, async () => {
    expect(stoppable(hidden), "the app still runs").toBe(true);
    expect(windowsShown(main.pid), "its windows a person sees").toBe(0);
    return (await powershellAsync(iconHostScript(main, EXE))) === "host" ? true : null;
  });
  // A window that comes late counts too.
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    expect(windowsShown(main.pid), "its windows a person sees").toBe(0);
    await sleep(500);
  }
  expect(stoppable(hidden), "the app still runs").toBe(true);
  expect(entry(), "the entry").toBe(command);
});

test("#5665: opened after that start, the app has the same bot and chat in its window, and the same engine", async () => {
  const again = await ending(start(EXE), 60_000);
  expect(again, "a person's start hands over and ends").toMatchObject({ code: 0, failed: false });
  await expect.poll(() => windowsShown(hidden.pid!), { timeout: 60_000 }).toBe(1);
  const seen = await walkWindow({
    which: "the window after a start at sign-in",
    look: async (press) =>
      parseLook(await powershellAsync(lookScript(hidden.pid!, PROFILE, press))),
    ...{ bot: BOT, task: TASK, reply: REPLY, busy: null },
    limits: { show: 120_000, press: 60_000 },
  });
  expect(seen.filter(({ ok }) => !ok)).toEqual([]);
  await signOut(hidden);

  // Its engine's own identity can only be asked in a start that is driven, on the same folder.
  await driven(async (page) => {
    await expect.poll(() => kept(page), { timeout: 60_000 }).toEqual(before);
    await openTask(page);
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText(ASKED, { exact: true })).toHaveCount(1, { timeout: 30_000 });
    await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(1);
  });
});
