// #592: the gateway restarts with the app connected (as it does after an OpenClaw update).
// The app reconnects and loads bots and tasks again by itself, and once the connection is
// back nothing says it is offline: a message sends and the bot answers.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { get } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import {
  approve as approveDevices,
  openInstance,
  type DevInstance,
} from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";

/** This run's own development gateway instance, created by global setup. */
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

// What each stage of the check may take. Each limit says where it comes from: a measurement in
// #914, a promise the app makes, or the check's own choice. A stage that fails or runs out of
// time says which stage it was.
/** The page fixture: a new browser context and page. The check's own choice. */
const PAGE_MS = 30_000;
/**
 * Open the app, pair it, make and open the task. Two plain runs measured 1.3 to 41.0 s over
 * six repeats. The 120 s budget leaves room for the browser and device approvals under load.
 */
const SETUP_MS = 120_000;
/**
 * From the restart request to the app reading the gateway as gone and the gateway ready again,
 * one deadline for both. Without the skills watcher the slowest restart measured was 43 s, while
 * a release build ran on the same Mac; the slowest plain one was 20.2 s. The socket closes only
 * after the config reloader's watch does, one more native close, which a busy file-event daemon
 * can hold too. This allows the 43 s nearly 3 times.
 */
const RESTART_MS = 120_000;
/**
 * From the gateway's readiness to the app connected and loaded again, with no strip, what the app
 * promises once the gateway can take it: its next try within 30 s (its reconnect backoff's cap),
 * the try itself within the gateway's 15 s handshake window, then its bots and tasks within
 * 15 s, an allowance that is the check's own choice. The six plain repeats took 5.7 to 22.7 s
 * from readiness to strip clearance, and 3.8 to 4.3 s from observed reconnect through reload and
 * strip clearance. Both include the 4 s the UI shows Synced.
 */
const RECOVERY_MS = 60_000;
/** The scripted reply, including the send: the 60 s limit the check had before #914. */
const REPLY_MS = 60_000;
/**
 * Another minute for a delayed gateway to accept the cleanup calls after restart times out. The
 * check's own choice.
 */
const CLEANUP_MS = 60_000;
// Reporting reserves, the check's own choices: 5 s for a timed-out assertion in a stage to
// report its own error before any pending CLI call is aborted, and 15 s past every stage for
// Playwright's own reporting.
const STAGE_REPORT_MS = 5_000;
const REPORTING_MS = 15_000;
const STAGES = 6;
// The loopback probe normally answers immediately. A 2 s limit keeps a stalled server from
// holding a probe, and a 500 ms poll keeps the readiness mark within about half a second of
// readiness: the check's own choices.
const PROBE_MS = 2_000;
const PROBE_INTERVAL_MS = 500;
// A 2 s pause avoids spawning CLI processes back to back while the gateway is away.
const CLEANUP_RETRY_MS = 2_000;
// The seeded instance shows four bots. Setup polling and visibility assertions that wait for the
// gateway stop at 30 s each, the check's own choice. The 1 s approval interval gives a pending
// request time to land.
const SEEDED_BOTS = 4;
const SETUP_STEP_MS = 30_000;
const APPROVAL_INTERVAL_MS = 1_000;
// Before the restart is asked, the window must have read as connected and settled for 2 s,
// looked at every 250 ms: the check's own choices. A grant of access reconnects the app, and the
// strip that follows shows for 4 s.
const SETTLED_MS = 2_000;
const SETTLED_INTERVAL_MS = 250;

/**
 * When the gateway that answers its own readiness probe with 200 started (a `Date.now()` time),
 * or null when it does not answer 200. To a local request the probe reports the gateway's uptime,
 * and a restart starts the gateway again in the same process with its uptime from zero, so this
 * tells the restarted gateway from the one before it. Asked with a short limit, on a connection of
 * its own: Node 26's `fetch` reuses a kept-alive connection, and once a restarting gateway has
 * closed it, the next request can throw outside its promise (`setTypeOfService EINVAL`).
 */
function readySince(): Promise<number | null> {
  const port = openInstance(INSTANCE).runner.gatewayPort();
  return new Promise((resolve) => {
    const signal = AbortSignal.timeout(PROBE_MS);
    get({ host: "127.0.0.1", port, path: "/readyz", agent: false, signal }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("error", () => resolve(null));
      response.on("end", () => {
        if (response.statusCode !== 200) return resolve(null);
        try {
          const { uptimeMs } = JSON.parse(body) as { uptimeMs?: unknown };
          resolve(typeof uptimeMs === "number" ? Date.now() - uptimeMs : null);
        } catch {
          resolve(null);
        }
      });
    }).on("error", () => resolve(null));
  });
}

/** `error` with its message, and the first line of its stack, starting with `name: `. */
function named(name: string, error: unknown): Error {
  const failure = error instanceof Error ? error : new Error(String(error));
  const old = failure.message;
  if (old.startsWith(`${name}: `)) return failure;
  failure.message = `${name}: ${old}`;
  if (failure.stack?.includes(old))
    failure.stack = failure.stack.replace(old, () => failure.message);
  return failure;
}

/**
 * A named deadline shared by all the waits in a stage. It runs `ms` from now, or from `from` (a
 * `Date.now()` time) when the stage's clock started before the stage itself.
 */
async function stage<T>(
  name: string,
  ms: number,
  run: (left: () => number, signal: AbortSignal) => Promise<T>,
  from = Date.now(),
): Promise<T> {
  const until = performance.now() + ms - (Date.now() - from);
  const expired = new Error(`not done within ${ms / 1000} s`);
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        reject(expired);
        abort.abort(expired);
      },
      Math.max(0, until - performance.now()) + STAGE_REPORT_MS,
    );
  });
  const left = () => {
    const remaining = Math.ceil(until - performance.now());
    if (remaining <= 0) throw expired;
    return remaining;
  };
  try {
    left();
    const result = await Promise.race([run(left, abort.signal), late]);
    left();
    return result;
  } catch (error) {
    throw named(name, error);
  } finally {
    clearTimeout(timer);
    // However the stage ends, any CLI call or wait it started and left running stops here.
    abort.abort(new Error(`${name} ended`));
  }
}

/** The instance, with every CLI call it makes ended when `signal` aborts. */
function instance(signal: AbortSignal): DevInstance {
  const inst = openInstance(INSTANCE);
  const run = inst.runner.run.bind(inst.runner);
  inst.runner.run = (args, options = {}) => run(args, { signal, ...options });
  return inst;
}

/** A gateway method, called with the instance's own operator credentials. */
async function gatewayCall<T>(method: string, params: unknown, signal: AbortSignal): Promise<T> {
  const result = await instance(signal).runner.run([
    "gateway",
    "call",
    method,
    "--params",
    JSON.stringify(params),
    "--json",
  ]);
  if (result.status !== 0) throw new Error(`${method} failed:\n${result.stdout}${result.stderr}`);
  return parseJsonOutput<T>(result.stdout);
}

/** Approve the app's pending request. Once `signal` aborts, no approval call runs or stays. */
async function approve(left: () => number, signal: AbortSignal) {
  const inst = instance(signal);
  await expect
    .poll(
      async () => {
        signal.throwIfAborted();
        return (await approveDevices(inst)).length;
      },
      { timeout: Math.min(SETUP_STEP_MS, left()), intervals: [APPROVAL_INTERVAL_MS] },
    )
    .toBeGreaterThan(0);
}

/** The shared preview host, paired, with the access to send. */
async function openShell(page: Page, left: () => number, signal: AbortSignal) {
  await page.goto(process.env.CLAWTRATE_E2E_URL!, { timeout: left() });
  const connect = page.getByRole("button", { name: "Use the development gateway" });
  const bots = page.getByTestId("bot");
  await expect
    .poll(async () => (await connect.isVisible()) || (await bots.count()) >= SEEDED_BOTS, {
      timeout: Math.min(SETUP_STEP_MS, left()),
    })
    .toBe(true);
  if (await connect.isVisible()) {
    await connect.click({ timeout: left() });
    await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
      timeout: Math.min(SETUP_STEP_MS, left()),
    });
    await approve(left, signal);
  }
  await expect(bots).toHaveCount(SEEDED_BOTS, { timeout: Math.min(SETUP_STEP_MS, left()) });
}

/** This check's own task: new on every run, with what is known of its creation. */
type Task = {
  key: string;
  title: string;
  /** Unique to this run: it names the task and is sent in the message. */
  suffix: string;
  /** The `sessions.create` call, once made. */
  creating: Promise<unknown> | null;
  /** That call has returned or failed. Until then the gateway may still make the task. */
  createSettled: boolean;
  /** Ends the create call if it is still running when cleanup ends. */
  createAbort: AbortController;
};

function newTask(): Task {
  // Four random bytes keep a repeat from colliding with a task left by an interrupted run.
  const suffix = randomBytes(4).toString("hex");
  return {
    key: `agent:otto:check-after-a-restart-${suffix}`,
    title: `After a restart ${suffix}`,
    suffix,
    creating: null,
    createSettled: false,
    createAbort: new AbortController(),
  };
}

/** Make the task on the gateway and open it, with the composer there to send from. */
async function ownTask(page: Page, task: Task, left: () => number, signal: AbortSignal) {
  const { key, title } = task;
  left();
  // Not ended with setup: if setup runs out first, cleanup waits for this call to settle.
  task.creating = gatewayCall(
    "sessions.create",
    { key, agentId: "otto", label: title },
    task.createAbort.signal,
  ).finally(() => {
    task.createSettled = true;
  });
  await task.creating;
  const list = page.getByRole("list", { name: "Otto's tasks" });
  await expect
    .poll(
      async () => {
        const row = page.getByTestId("bot-list").getByRole("button", { name: /^Otto\b/ });
        if ((await row.getAttribute("aria-expanded", { timeout: left() })) !== "true")
          await row.click({ timeout: left() });
        const showAll = list.getByRole("button", { name: /^Show all/ });
        if ((await showAll.count()) > 0) await showAll.click({ timeout: left() });
        return list.getByTestId("task").filter({ hasText: title }).count();
      },
      { timeout: Math.min(SETUP_STEP_MS, left()) },
    )
    .toBeGreaterThan(0);
  await list.getByTestId("task").filter({ hasText: title }).first().click({ timeout: left() });
  // A task with no message yet has no title heading; its title pill names it.
  await expect(page.getByRole("button", { name: `Otto, ${title}. Show details.` })).toBeVisible({
    timeout: left(),
  });
  const bar = page.getByRole("region", { name: "Access" });
  const asking = bar.getByRole("button", { name: /^Request (access|again)$/ });
  if ((await asking.count()) > 0) {
    await asking.click({ timeout: left() });
    await approve(left, signal);
  }
  await expect(page.getByTestId("composer-input")).toBeVisible({
    timeout: Math.min(SETUP_STEP_MS, left()),
  });
}

/** Archive, then delete the check's task with its transcript, so Otto keeps his seeded tasks. */
async function removeTaskOnce(task: Task, signal: AbortSignal): Promise<void> {
  const { key } = task;
  // Read before the describe: an absence counts only if the create had settled by then.
  const createSettled = task.creating === null || task.createSettled;
  const { session } = await gatewayCall<{ session: { sessionId: string } | null }>(
    "sessions.describe",
    { key },
    signal,
  );
  if (session === null) {
    if (createSettled) return;
    throw new Error("no task yet, but its sessions.create had not settled");
  }
  if (!session?.sessionId) throw new Error("sessions.describe did not confirm a task ID");
  await gatewayCall("chat.abort", { sessionKey: key }, signal).catch(() => {});
  await gatewayCall(
    "sessions.patch",
    { key, archived: true, expectedSessionId: session.sessionId },
    signal,
  );
  const result = await gatewayCall<{ deleted?: unknown }>(
    "sessions.delete",
    { key, archivedOnly: true, deleteTranscript: true, expectedSessionId: session.sessionId },
    signal,
  );
  if (result.deleted !== true) throw new Error("sessions.delete did not confirm deletion");
}

/** Retry cleanup while the gateway is still coming back from the restart. */
async function removeTask(task: Task): Promise<void> {
  try {
    await stage(
      `cleanup: could not confirm removal of ${task.key}`,
      CLEANUP_MS,
      async (left, signal) => {
        for (;;) {
          try {
            return await removeTaskOnce(task, signal);
          } catch (error) {
            if (signal.aborted || left() <= CLEANUP_RETRY_MS) throw error;
            await delay(CLEANUP_RETRY_MS, undefined, { signal });
            left();
          }
        }
      },
    );
  } finally {
    task.createAbort.abort();
  }
}

/**
 * The window reads as connected and settled: not lost, no strip, no access bar. In the page;
 * `watchWindow` repeats it, since a function passed to the page takes nothing from outside.
 */
function settledNow(): boolean {
  return !document.querySelector(
    '.app[data-connection="lost"], [data-testid="status-strip"], [data-testid="access-bar"]',
  );
}

/** Wait until the window has stayed connected and settled for `SETTLED_MS`. */
async function settle(page: Page, left: () => number, signal: AbortSignal) {
  const until = performance.now() + Math.min(SETUP_STEP_MS, left());
  let since: number | null = null;
  for (;;) {
    const now = performance.now();
    if (await page.evaluate(settledNow)) since ??= now;
    else since = null;
    if (since !== null && now - since >= SETTLED_MS) return;
    if (now >= until)
      throw new Error(`the app did not stay connected and settled for ${SETTLED_MS / 1000} s`);
    await delay(SETTLED_INTERVAL_MS, undefined, { signal });
    left();
  }
}

type Strip = { text: string; lost: boolean };
type Seen = {
  lostAt: number | null;
  strips: Strip[];
  offlineWhileUp: string[];
  offlineWhileLost: string[];
};

/**
 * Start watching the window, if it reads as connected and settled now (`settledNow`). From then
 * on: when it first read as lost, every strip it showed and whether the window read as lost then,
 * anything that said offline or reconnecting while the connection was up, and, while it was lost,
 * a missing strip or a strip or footer that said offline. Returns whether it was connected and
 * settled.
 */
function watchWindow(): boolean {
  if (
    document.querySelector(
      '.app[data-connection="lost"], [data-testid="status-strip"], [data-testid="access-bar"]',
    )
  )
    return false;
  const seen: Seen = { lostAt: null, strips: [], offlineWhileUp: [], offlineWhileLost: [] };
  (window as unknown as { seen: Seen }).seen = seen;
  const look = () => {
    const lost = !!document.querySelector('.app[data-connection="lost"]');
    if (lost) seen.lostAt ??= Date.now();
    const text = document.querySelector('[data-testid="status-strip"]')?.textContent;
    const last = seen.strips.at(-1);
    if (text && (last?.text !== text || last.lost !== lost)) seen.strips.push({ text, lost });
    if (lost) {
      // The gateway said it was restarting, so until its next hello the strip says so (#913).
      if (!text) seen.offlineWhileLost.push("no strip");
      const footer = document.querySelector(".rail-footer .gateway-pill-text")?.textContent;
      for (const words of [text, footer])
        if (words && /Offline/.test(words)) seen.offlineWhileLost.push(words);
      return;
    }
    const placeholder = document
      .querySelector('[data-testid="composer-input"]')
      ?.getAttribute("placeholder");
    const phrase = document.querySelector('[data-testid="status-phrase"]')?.textContent;
    for (const words of [placeholder, phrase])
      if (words && /^(Offline|Reconnecting)/.test(words)) seen.offlineWhileUp.push(words);
  };
  new MutationObserver(look).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  return true;
}

/** The strips the window showed, as one line for a failure message. */
const stripLine = (strips: Strip[]) =>
  strips.map(({ text, lost }) => `${text}${lost ? " (lost)" : ""}`).join(" | ") || "none";

/** When the page fixture's set-up began. */
let fixtureFrom = 0;
test.beforeEach(() => {
  // Set before the page fixture, so its time counts against the test's whole budget, and
  // marked, so that the check can bound it on its own.
  test.setTimeout(
    PAGE_MS +
      SETUP_MS +
      RESTART_MS +
      RECOVERY_MS +
      REPLY_MS +
      CLEANUP_MS +
      STAGES * STAGE_REPORT_MS +
      REPORTING_MS,
  );
  fixtureFrom = Date.now();
});

test("#592: the gateway restarted with the app connected: the app recovers by itself, and nothing says offline once it is back", async ({
  page,
}) => {
  // The task is removed however the check ends, its setup included.
  const task = newTask();
  // Report each stage mark to the nearest tenth of a second from the start of the check.
  const at: Record<string, number> = { started: Date.now() };
  const seen = () => page.evaluate(() => (window as unknown as { seen: Seen }).seen);
  let failed = false;
  try {
    // The page fixture had its own bound, before the stages' clocks started.
    await stage("page", PAGE_MS, async () => {}, fixtureFrom);

    await stage("setup", SETUP_MS, async (left, signal) => {
      await openShell(page, left, signal);
      await ownTask(page, task, left, signal);
      await settle(page, left, signal);
    });

    // The gateway restarts in its own process, with its state, as an update restarts it. The app
    // must have been connected when it was asked, and read it as gone at or after the request.
    // Its readiness is probed on its own clock from the request: the first 200 from a gateway
    // that started after the request.
    const readyAt = await stage("restart", RESTART_MS, async (left, signal) => {
      if (!(await page.evaluate(watchWindow)))
        throw new Error("the app was not connected and settled when the restart was requested");
      const probes: { to: number; since: number | null }[] = [];
      let probing = true;
      at.requested = Date.now();
      const prober = (async () => {
        while (probing) {
          const since = await readySince();
          probes.push({ to: Date.now(), since });
          await delay(PROBE_INTERVAL_MS, undefined, { signal }).catch(() => {});
          if (signal.aborted) return;
        }
      })();
      try {
        await gatewayCall(
          "gateway.restart.request",
          { reason: "clawtrate-e2e", skipDeferral: true },
          signal,
        );
        const lostAt = async () => (await seen()).lostAt;
        await expect
          .poll(lostAt, { message: "the app never read the gateway as gone", timeout: left() })
          .not.toBeNull();
        at.gone = (await lostAt())!;
        expect(
          at.gone,
          "the app read the gateway as gone before the restart was requested",
        ).toBeGreaterThanOrEqual(at.requested);
        // The reported start can only read later than the real one (the answer's travel, and
        // the gateway's readiness cached for up to 1 s), never earlier, so the gateway from
        // before the request, up since before set-up settled, can't pass for the new one.
        const fresh = () =>
          probes.find((probe) => probe.since !== null && probe.since >= at.requested!)?.to;
        await expect
          .poll(fresh, {
            message: "the gateway was not ready again",
            timeout: left(),
            intervals: [PROBE_INTERVAL_MS],
          })
          .toBeDefined();
        at.ready = fresh()!;
        return at.ready;
      } finally {
        probing = false;
        await prober;
      }
    });

    // Back, and loaded again with nothing pressed, within its time from the gateway's readiness:
    // the window showed the loss and then Synced, which the app shows only once bots, tasks and
    // the open task have loaded again; no strip is left, nothing reads as lost.
    const app = page.locator(".app");
    const input = page.getByTestId("composer-input");
    const strip = page.getByTestId("status-strip");
    let stripsBefore = 0;
    await stage(
      "recovery",
      RECOVERY_MS,
      async (left) => {
        await expect(app, "the app still read as lost").not.toHaveAttribute(
          "data-connection",
          "lost",
          { timeout: left() },
        );
        at.connected = Date.now();
        await expect(strip).toHaveCount(0, { timeout: left() });
        const { strips } = await seen();
        const lostStrip = strips.findIndex((shown) => shown.lost);
        const synced = strips.findIndex(
          (shown, i) => i > lostStrip && !shown.lost && /^Synced/.test(shown.text),
        );
        expect(lostStrip >= 0 && synced > lostStrip, stripLine(strips)).toBe(true);
        expect(
          strips.some(({ text }) => /Couldn't load/.test(text)),
          stripLine(strips),
        ).toBe(false);
        // The gateway said it was restarting, so the strip said that, not "Reconnecting" (#913).
        expect(
          strips.some(({ text }) => text.includes("Restarting OpenClaw")),
          stripLine(strips),
        ).toBe(true);
        expect(
          strips.some(({ text }) => text.includes("Reconnecting")),
          stripLine(strips),
        ).toBe(false);
        expect((await seen()).offlineWhileLost, stripLine(strips)).toEqual([]);
        stripsBefore = strips.length;
        await expect(page.getByTestId("bot")).toHaveCount(SEEDED_BOTS, { timeout: left() });
        await expect(
          page.getByRole("button", { name: `Otto, ${task.title}. Show details.` }),
        ).toBeVisible({ timeout: left() });
        await expect(input).not.toHaveAttribute("placeholder", /Offline/, { timeout: left() });
        await expect(
          page.getByText(/Offline\. Messages send|Reconnecting\. Last seen/),
        ).toHaveCount(0, { timeout: left() });
        at.loaded = Date.now();
      },
      readyAt,
    );

    // A message unique to this run sends, and its completed reply lands in this task.
    await stage("reply", REPLY_MS, async (left) => {
      const prompt = `Are you back? Check ${task.suffix}.`;
      const transcript = page.getByTestId("transcript");
      await input.fill(prompt, { timeout: left() });
      await input.press("Enter", { timeout: left() });
      await expect(
        transcript.locator('[data-testid="transcript-turn"][data-role="user"]', {
          hasText: prompt,
        }),
      ).toBeVisible({ timeout: left() });
      // The scripted model quotes an unscripted prompt in its reply. A reply cut off by a failure
      // keeps its text, captioned "Incomplete", and one a stop cut off ends in the stop's note:
      // neither counts.
      const incomplete = page.getByTestId("incomplete");
      const reply = transcript.locator('[data-testid="transcript-turn"][data-role="assistant"]', {
        hasText: prompt,
      });
      await expect(reply.filter({ hasNot: incomplete })).toBeVisible({ timeout: left() });
      await expect(page.getByTestId("stop-note")).toHaveCount(0, { timeout: left() });
      await expect(
        page.getByRole("button", { name: `Otto, ${task.title}. Show details.` }),
      ).toBeVisible({ timeout: left() });
      await expect(page.getByText("Sends when reconnected")).toHaveCount(0, { timeout: left() });
      await expect(app).not.toHaveAttribute("data-connection", "lost", { timeout: left() });
      // The strip stayed gone through the reply, and at no moment while the connection was up
      // did anything say it was offline.
      await expect(strip).toHaveCount(0, { timeout: left() });
      const after = await seen();
      expect(stripLine(after.strips.slice(stripsBefore))).toBe("none");
      expect(after.offlineWhileUp).toEqual([]);
      // Still complete after the checks above: no caption came late.
      await expect(transcript.getByTestId("incomplete")).toHaveCount(0, { timeout: left() });
      at.replied = Date.now();
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    test.info().annotations.push({
      type: "stages",
      description: Object.entries(at)
        .map(([mark, time]) => `${mark} ${((time - at.started!) / 1000).toFixed(1)} s`)
        .join(", "),
    });
    // The check's own failure stays the failure; a cleanup that fails after it is reported too.
    await removeTask(task).catch((error: unknown) => {
      if (!failed) throw error;
      console.error(error instanceof Error ? error.message : error);
    });
  }
});
