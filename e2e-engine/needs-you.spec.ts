// What needs you, on the rail: each question and approval a task waits on, led by the decision and
// what answering it changes, with the task it came from. A request answered on another device
// leaves the list here, and its notification is closed, before it is ever chosen; choosing a notification
// opens its task and answers nothing; one request makes one notification. Apart from them, in Usage, a plan's limit
// says when it was read, and a stale, a missing and an unreachable one each say so with no number.
// The engine is this file's own (needs-you-engine.ts), with two apps on it; the notifications are
// the desktop host's own, shown on a stand-in of the system's.

import { expect, test, type Page } from "@playwright/test";
import { startNotifications } from "../apps/desktop/src/main/notifications.ts";
import type { NoticeTarget } from "../packages/core/src/index.ts";
import { answeredAs } from "./answers.ts";
import {
  CONNECTOR,
  MAC_ASK,
  REPORTED,
  startNeedsYouEngine,
  USED_PERCENT,
  type NeedsYouEngine,
} from "./needs-you-engine.ts";
import { seedBot, seedTask } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";
import { openMain, openViewer, sendFrom, stampOf, type Viewer } from "./viewer.ts";

const PICTURES = process.env.CLAWTRATE_NEEDS_YOU_PICTURES;

let own: NeedsYouEngine;
test.beforeAll(async () => {
  own = await startNeedsYouEngine();
});
test.afterAll(async () => own?.stop());

const needs = (page: Page) => page.getByTestId("rail-needs-you");
const need = (page: Page, words: string) =>
  needs(page).getByTestId("rail-need").filter({ hasText: words });
const held = (viewer: Viewer, key: string) => viewer.state().transcripts[key];
const listed = (viewer: Viewer, botId: string, key: string) =>
  viewer.state().tasksByBot[botId]?.find((task) => task.key === key);

/** Once every motion on the page that ends has ended: a picture shows the still pose. */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime))
        .map((each) => each.finished.catch(() => undefined)),
    ),
  );
}

/**
 * The place as it is now, wide and phone-wide, dark then light, when pictures are asked for. On a
 * phone's width with `list`, the list of tasks, which an open task covers there.
 */
async function picture(page: Page, name: string, list = false) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  for (const look of ["dark", "light"]) {
    await theme(look);
    for (const [width, height, label] of [
      [1440, 900, "1440"],
      [390, 844, "phone"],
    ] as const) {
      await page.setViewportSize({ width, height });
      const back = page.getByRole("button", { name: "Back to bots" });
      if (list && label === "phone" && (await back.isVisible())) await back.click();
      await settled(page);
      await page.screenshot({ path: `${PICTURES}/${name}-${look}-${label}.png` });
    }
  }
  await theme("dark");
  await page.setViewportSize(size);
}

/**
 * The desktop host's notifications, following the first app as its window's host does, on a
 * stand-in of the system's: each one shown, whether the host closed it, and what choosing it hands
 * the window.
 */
async function notifications(viewer: Viewer) {
  const shown: { title: string; body: string; choose: () => void; closed: boolean }[] = [];
  const host = startNotifications({
    system: {
      show(text, events) {
        const entry = { ...text, choose: events.chosen, closed: false };
        shown.push(entry);
        events.shown();
        return { close: () => (entry.closed = true) };
      },
    },
    file: { read: async () => null, write: async () => {} },
    platform: "darwin",
    focused: () => false,
    current: () => viewer.state(),
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    changed() {},
    chosen() {},
  });
  await host.ready;
  host.update(viewer.state(), false);
  /** The notifications shown, once the host has seen the app's state as it is now. */
  const after = () => {
    host.update(viewer.state(), true);
    return shown;
  };
  return { after, take: (): NoticeTarget | null => host.take(), stop: () => host.stop() };
}

async function openSettings(page: Page) {
  await page.goto(own.url);
  // The page can load before the engine answers and the app installs its shortcut.
  await expect(page.getByRole("textbox", { name: /^Message / })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
}

// First, while this file's engine has run nothing yet.
test("#3783 review: Usage reads what runs used once each time it is shown, and nothing while the list covers it, narrow and wide", async ({
  page,
}) => {
  await seedBot(own.url, "Hornbeam");
  // Every command the page sends, in order, as it sends them.
  const sent: string[] = [];
  await page.routeWebSocket(/\/bridge/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as { type?: string; command?: { type: string } };
      if (parsed.type === "command" && parsed.command) sent.push(parsed.command.type);
      server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  const reads = () => sent.filter((type) => type === "readUsageHistory").length;
  const usage = page.getByTestId("settings-usage");
  const limits = page.getByTestId("limits");
  // Narrow: the list first; the page reads once it is shown.
  await page.setViewportSize({ width: 390, height: 844 });
  await openSettings(page);
  const plan = settingsPage(page).getByRole("button", { name: "Usage", exact: true });
  await plan.click();
  await expect(limits).toBeVisible();
  await expect.poll(reads).toBe(1);
  // Back to the list and in again: the same page, and what it read is still shown.
  await page.getByRole("button", { name: "Back to settings", exact: true }).click();
  await expect(plan).toBeVisible();
  await plan.click();
  await expect(usage).toBeVisible();
  await expect(limits).toBeVisible();
  expect(reads()).toBe(1);
  await page.keyboard.press("Escape");
  // Wide: it reads as it is shown; away to General and back, it reads once more.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  await plan.click();
  await expect(usage).toBeVisible();
  await expect.poll(reads).toBe(2);
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await expect(usage).toHaveCount(0);
  expect(reads()).toBe(2);
  await settings.getByRole("button", { name: "Usage", exact: true }).click();
  await expect(limits).toBeVisible();
  await expect.poll(reads).toBe(3);
});

// Before the others, whose requests stay open: its row is never folded away.
test("#6447: a row opens a long chat at its question, though it was left further up or is open there, and the draft in it stays", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Tutsan");
  await seedTask(own.url, botId, "Order seeds");
  const other = await openViewer(own.otherUrl);
  try {
    const key = await openMain(other, botId);
    await sendFrom(other, key, "Count the pots");
    await expect.poll(() => held(other, key)?.runs.at(-1)?.state).toBe("completed");
    await sendFrom(other, key, "Ask me a question");
    await page.goto(own.url);
    const row = need(page, "Which bed should I water?");
    await row.click();
    const north = page.getByTestId("question-card").getByRole("button", { name: "North bed" });
    const field = page.getByTestId("composer-input");
    const chat = page.getByTestId("transcript");
    await expect(north).toBeFocused();
    await field.fill("Buy more labels");
    for (const away of [false, true]) {
      await chat.hover();
      await page.mouse.wheel(0, -3000);
      await expect(page.getByTestId("jump-latest")).toBeVisible();
      await expect(north).not.toBeInViewport();
      if (away) {
        const tasks = page.getByRole("list", { name: "Tutsan's tasks" });
        await tasks.getByTestId("task").filter({ hasText: "Order seeds" }).click();
        await expect(north).toHaveCount(0);
        await expect(field).toHaveValue("");
      }
      await row.click();
      await expect(north).toBeFocused();
      await expect(north).toBeInViewport({ ratio: 1 });
      await expect(field).toHaveValue("Buy more labels");
    }
    await north.click();
    await expect(chat.getByText("Watered the bed you chose.")).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(field).toHaveValue("Buy more labels");
  } finally {
    other.close();
  }
});

test("#3783 #6763: a question answered on another device leaves Needs you at once and closes its notification before it is chosen, and makes one notification", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Sorrel");
  const here = await openViewer(own.url);
  const other = await openViewer(own.otherUrl);
  const notified = await notifications(here);
  try {
    await page.goto(own.url);
    // Asked on the other device: this one lists it, the decision first, without opening the task.
    const key = await openMain(other, botId);
    await expect.poll(() => listed(here, botId, key) !== undefined).toBe(true);
    notified.after();
    await sendFrom(other, key, "Ask me a question");
    const row = need(page, "Which bed should I water?");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAccessibleName(
      // The bot's own conversation, by the name the rail lists it under.
      "Question: Which bed should I water? Your answer lets Sorrel go on. From Sorrel · Main. Opens the task to answer.",
    );
    await expect(needs(page).getByLabel("1 waiting")).toBeVisible();
    await expect.poll(() => notified.after().length).toBe(1);
    expect(notified.after()[0]).toMatchObject({ title: "Sorrel", closed: false });
    await picture(page, "rail-open", true);

    // Answered on the other device: gone here, before the notification is chosen.
    await expect.poll(() => held(other, key)?.questions.length).toBe(1);
    await other.call({
      type: "answerQuestion",
      key,
      questionId: held(other, key)!.questions[0]!.id,
      answers: { answer: [{ option: 0 }] },
    });
    await expect(needs(page)).toHaveCount(0);

    // Once this app's host has it answered, its notification is closed, and none is made again.
    await expect.poll(() => listed(here, botId, key)?.asking).toBeUndefined();
    expect(notified.after()).toEqual([expect.objectContaining({ title: "Sorrel", closed: true })]);
    // Its chat keeps the question and what was answered.
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Sorrel(,|$)/ })
      .click();
    await expect(
      page.getByTestId("transcript").getByText("Watered the bed you chose."),
    ).toBeVisible();
    await answeredAs(page, "Which bed should I water?", "North bed");
    await expect(needs(page)).toHaveCount(0);
  } finally {
    notified.stop();
    here.close();
    other.close();
  }
});

test("#3783: a notification chosen in the moment before its question is answered elsewhere opens the task as it has become, and answers nothing", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Fleabane");
  const here = await openViewer(own.url);
  const other = await openViewer(own.otherUrl);
  const notified = await notifications(here);
  try {
    await page.goto(own.url);
    const key = await openMain(other, botId);
    await expect.poll(() => listed(here, botId, key) !== undefined).toBe(true);
    notified.after();
    await sendFrom(other, key, "Ask me a question");
    await expect.poll(() => notified.after().length).toBe(1);

    // Chosen: the system takes it, and the window is handed its task.
    notified.after()[0]!.choose();
    expect(notified.take()).toMatchObject({ botId, taskKey: key, card: "question" });
    // Answered on the other device before the window opens it: nothing more for the request.
    await expect.poll(() => held(other, key)?.questions.length).toBe(1);
    await other.call({
      type: "answerQuestion",
      key,
      questionId: held(other, key)!.questions[0]!.id,
      answers: { answer: [{ option: 0 }] },
    });
    await expect.poll(() => listed(here, botId, key)?.asking).toBeUndefined();
    expect(notified.after()).toHaveLength(1);

    // The task it names opens as it has become: the other device's answer, once, and no card.
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Fleabane(,|$)/ })
      .click();
    await expect(
      page.getByTestId("transcript").getByText("Watered the bed you chose."),
    ).toBeVisible();
    await answeredAs(page, "Which bed should I water?", "North bed");
    expect(held(other, key)!.questions[0]).toMatchObject({ status: "answered" });
  } finally {
    notified.stop();
    here.close();
    other.close();
  }
});

test("#3783: choosing an approval's notification approves nothing: the row still waits, and the task shows it to allow or decline", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Tansy");
  const here = await openViewer(own.url);
  const other = await openViewer(own.otherUrl);
  const notified = await notifications(here);
  try {
    await page.goto(own.url);
    const key = await openMain(other, botId);
    await expect.poll(() => listed(here, botId, key) !== undefined).toBe(true);
    notified.after();
    await sendFrom(other, key, "Ask for approval");
    const row = need(page, "Turn on the hose?");
    await expect(row).toHaveAccessibleName(
      "Approval: Turn on the hose? Tansy waits until you allow or decline it. From Tansy · Main. Opens the task to answer.",
    );
    await expect.poll(() => notified.after().length).toBe(1);

    // Chosen, and taken by the window: it names the task and its card, and nothing is answered.
    notified.after()[0]!.choose();
    expect(notified.take()).toEqual({
      gatewayId: expect.any(String),
      botId,
      taskKey: key,
      sessionId: expect.any(String),
      card: "approval",
      requestId: expect.any(String),
    });
    await expect.poll(() => held(other, key)?.approvals.length).toBe(1);
    expect(held(other, key)!.approvals[0]).toMatchObject({ status: "pending" });
    expect(listed(here, botId, key)?.asking).toMatchObject({
      kind: "approval",
      prompt: "Turn on the hose?",
    });
    await expect(row).toHaveCount(1);
    expect(notified.after()).toHaveLength(1);

    // The row opens the task, where the approval waits to be allowed or declined, here.
    await row.click();
    const card = page.getByTestId("approval-card");
    await expect(card).toContainText("Turn on the hose?");
    await expect(page.getByTestId("transcript").getByText("The hose is on.")).toHaveCount(0);
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.getByTestId("transcript").getByText("The hose is on.")).toBeVisible();
    expect(notified.after()).toHaveLength(1);
  } finally {
    notified.stop();
    here.close();
    other.close();
  }
});

test("#3783: a question left open while another run goes still waits after it, to be answered in its chat, and makes one notification", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Burnet");
  const here = await openViewer(own.url);
  const other = await openViewer(own.otherUrl);
  const notified = await notifications(here);
  /** Stops the task's run that is going now, on the other device. */
  const stop = async (key: string) => {
    const going = () =>
      held(other, key)?.runs.find((each) => each.state === "running" || each.state === "waiting");
    await expect.poll(() => going() !== undefined).toBe(true);
    const runId = going()!.id;
    await other.call({ type: "stopRun", key, runId });
    await expect
      .poll(() => held(other, key)?.runs.find((each) => each.id === runId)?.state)
      .toBe("stopped");
    return runId;
  };
  try {
    await page.goto(own.url);
    const key = await openMain(other, botId);
    await expect.poll(() => listed(here, botId, key) !== undefined).toBe(true);
    notified.after();
    await sendFrom(other, key, "Ask me a question");
    const row = need(page, "Which bed should I water?");
    await expect(row).toHaveCount(1);
    // Its run stopped, the question stays open on the record: the task waits on it.
    const first = await stop(key);
    await expect.poll(() => listed(here, botId, key)?.status).toBe("waiting");
    await expect(row).toHaveCount(1);
    const request = listed(here, botId, key)!.asking!.requestId;
    const onRecord = () => held(other, key)!.questions.map((each) => each.status);
    // Another message runs with the question still open on the record, and ends.
    await sendFrom(other, key, "Please wait");
    const second = () => held(other, key)?.runs.find((each) => each.id !== first);
    await expect.poll(() => second() !== undefined).toBe(true);
    if (second()!.state === "running" || second()!.state === "waiting") await stop(key);
    // The task's row in the list has no request while it is busy, but the record keeps this one open.
    expect(onRecord()).toEqual(["pending"]);
    // Then the very same request waits again, told of once, and its chat still takes the answer.
    await expect.poll(() => listed(here, botId, key)?.asking?.requestId).toBe(request);
    expect(onRecord()).toEqual(["pending"]);
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAccessibleName(/^Question: Which bed should I water\?/);
    await expect.poll(() => notified.after().length).toBe(1);
    expect(notified.after()).toMatchObject([{ title: "Burnet" }]);
    await row.click();
    const question = page.getByTestId("question-card");
    await expect(question).toContainText("Which bed should I water?");
    const north = question.getByRole("radio", { name: "North bed" });
    const send = question.getByRole("button", { name: "Send as new message" });
    await expect(north).toBeEnabled();
    await expect(send).toBeDisabled();
    await north.click();
    await expect(north).toBeChecked();
    await expect(send).toBeEnabled();
  } finally {
    notified.stop();
    here.close();
    other.close();
  }
});

test("#3783: a row names its task as the rail lists it, and follows a rename", async ({ page }) => {
  const botId = await seedBot(own.url, "Sedge");
  const key = await seedTask(own.url, botId, "Water the beds");
  const other = await openViewer(own.otherUrl);
  try {
    await page.goto(own.url);
    await other.call({ type: "openSession", key });
    await sendFrom(other, key, "Ask me a question");
    // Another check's question may still be open on this engine: this task's row is Sedge's.
    const row = need(page, "Which bed should I water?").filter({ hasText: "Sedge" });
    await expect(row).toHaveAccessibleName(
      / From Sedge · Water the beds\. Opens the task to answer\.$/,
    );
    await expect(row).toContainText("Sedge · Water the beds");
    // Renamed on the other device while it waits: the row says the new name, as the rail does.
    await other.call({ type: "renameTask", key, label: "Weed the beds", stamp: stampOf(other) });
    await expect(row).toHaveAccessibleName(
      / From Sedge · Weed the beds\. Opens the task to answer\.$/,
    );
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Sedge(,|$)/ })
      .click();
    await expect(
      page
        .getByRole("list", { name: "Sedge's tasks" })
        .getByTestId("task")
        .filter({ hasText: "Weed the beds" }),
    ).toHaveCount(1);
    await expect(row.locator(".rail-need-from")).toHaveText("Sedge · Weed the beds");
  } finally {
    other.close();
  }
});

test("#3783: a connector call and a Mac approval are only previews in the list: a row opens the full card, and only the card answers", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Sedum");
  const macKey = await seedTask(own.url, botId, "Tidy the desktop");
  const other = await openViewer(own.otherUrl);
  try {
    await page.goto(own.url);
    const key = await openMain(other, botId);
    await sendFrom(other, key, "Ask to send the reply");
    await other.call({ type: "openSession", key: macKey });
    await sendFrom(other, macKey, "Ask to use the Mac");
    const connector = need(page, CONNECTOR.prompt);
    const mac = need(page, MAC_ASK);
    await expect(connector).toHaveAccessibleName(
      `Approval: ${CONNECTOR.prompt} Allowing lets Sedum use mail: send. From Sedum · Main. Opens the task to answer.`,
    );
    await expect(mac).toHaveAccessibleName(
      `Approval: ${MAC_ASK} Allowing lets Sedum see this Mac’s screen, click and type. From Sedum · Tidy the desktop. Opens the task to answer.`,
    );
    // A preview has nothing that answers: each row is one press that opens its task.
    const rows = await needs(page).getByTestId("rail-need").count();
    expect(rows).toBeGreaterThanOrEqual(2);
    // Past three rows the list folds the rest behind its footer, which only shows more.
    const footer = await needs(page).locator(".rail-needs-more").count();
    await expect(needs(page).getByRole("button")).toHaveCount(rows + footer);
    await expect(
      needs(page).getByRole("button", {
        name: /^(Allow|Deny|Decline|Always allow|Allow for this task)\b/,
      }),
    ).toHaveCount(0);
    await expect(needs(page)).not.toContainText(CONNECTOR.reason.trim());
    /** The task's approval as the other device holds it, once it has it. */
    const pending = async (task: string) => {
      await expect.poll(() => held(other, task)?.approvals.length).toBe(1);
      return held(other, task)!.approvals[0]!.status;
    };

    // The connector's row opens its full card, with what the list leaves out; nothing is answered
    // until the card's own Allow.
    await connector.click();
    const card = page.getByTestId("approval-card");
    await expect(card).toContainText(CONNECTOR.reason.trim());
    expect(await pending(key)).toBe("pending");
    await expect(connector).toHaveCount(1);
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(page.getByTestId("transcript").getByText("Sent.")).toBeVisible();
    // Answered, it leaves the list; the one still waiting stays.
    await expect(connector).toHaveCount(0);

    // The Mac approval's row opens its own card, the one the chat shows; nothing is answered.
    await mac.click();
    await expect(page.getByTestId("approval-card")).toContainText(MAC_ASK);
    expect(await pending(macKey)).toBe("pending");
    await expect(mac).toHaveCount(1);
  } finally {
    other.close();
  }
});

// Last: it stops this file's engine.
test("#3783: Usage shows a limit, then plainly, with no number, when it is stale, missing or can't be reached", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Yarrow");
  const other = await openViewer(own.url);
  try {
    const key = await openMain(other, botId);
    await sendFrom(other, key, "Report your limits");
    await expect
      .poll(() => JSON.stringify(held(other, key)?.items ?? []).includes(REPORTED))
      .toBe(true);
  } finally {
    other.close();
  }
  await openSettings(page);
  const plan = () => settingsPage(page).getByRole("button", { name: "Usage", exact: true });
  await plan().click();
  const limits = page.getByTestId("limits");
  const chatgpt = limits.locator('[data-account="codex:codex"]');
  const claude = limits.locator('[data-account="claude:claude"]');
  // Fresh: the figure. When it was read is on its own page, and here once it is a while ago.
  await expect(chatgpt).toHaveAttribute("data-testid", "limit");
  // #4655: what is left of it.
  await expect(chatgpt).toContainText(`${100 - USED_PERCENT}%`);
  await expect(chatgpt).not.toContainText("Read ");
  await chatgpt.getByRole("button", { name: "Open Codex" }).click();
  await expect(page.getByTestId("limits-read")).toContainText(/\d+:\d\d\s[AP]M/);
  await page.getByRole("button", { name: "Back to Usage" }).click();
  // Missing: never reported, and said so.
  await expect(claude).toHaveAttribute("data-state", "missing");
  await expect(claude).toContainText("hasn't given its limits yet.");
  await expect(claude).not.toContainText("%");
  await picture(page, "plan-fresh");

  // Stale: the same reading, a day and more on, says so with no number, and names its day.
  const readOn = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
  await page.clock.setFixedTime(Date.now() + 26 * 3_600_000);
  await settingsPage(page).getByRole("button", { name: "Providers", exact: true }).click();
  await plan().click();
  await expect(chatgpt).toHaveAttribute("data-state", "stale");
  await expect(chatgpt).toContainText(
    new RegExp(`Last read ${readOn}, \\d+:\\d\\d\\s[AP]M, too long ago to go by\\.`),
  );
  await expect(chatgpt).not.toContainText("%");
  await expect(limits.getByRole("meter")).toHaveCount(0);
  await picture(page, "plan-stale");

  // The computer out of reach: each plan says so, with no number.
  await own.stopEngine();
  for (const each of [chatgpt, claude]) {
    await expect(each).toHaveAttribute("data-state", "offline");
    await expect(each).toContainText(/Can't reach .+, so no limits are shown now\./);
    await expect(each).not.toContainText("%");
  }
  await expect(limits.getByRole("meter")).toHaveCount(0);
  // Nor is what the bots used before shown as now's.
  await expect(page.getByTestId("usage-status")).toHaveText(
    /^Can't reach .+, so what your bots used can't be read now\.$/,
  );
  await expect(page.getByTestId("usage-report")).toHaveCount(0);
  await expect(page.getByTestId("usage-bot")).toHaveCount(0);
  await picture(page, "plan-offline");
});
