// The conversation on the engine, through the screens as they are: the Work drawer's focus while a
// turn runs, a streamed turn that leaves a reader where they are, work that goes on with the page
// closed, the host restarted under an open page, and history longer than a page. The web host's
// scripted agent plays the script its message picks (apps/desktop/src/engine/scripted-agents.ts);
// a second viewer (viewer.ts) acts as another window does. Each check makes a bot of its own.

import { expect, test, type Page } from "@playwright/test";
import { stopChild } from "../e2e/global-setup.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { answeredAs } from "./answers.ts";
import { seedBot } from "./seed.ts";
import { CONTINUE_TEXT, continueId } from "../packages/ui/src/continue-id.ts";
import { openMain, openViewer, sendFrom, type Viewer } from "./viewer.ts";

const SHARED = process.env.CLAWTRATE_E2E_URL!;
const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const said = (page: Page, text: string) => transcript(page).getByText(text, { exact: true });
const userRows = (page: Page) => transcript(page).locator('.msg[data-role="user"]');

/** The scripted replies: to a message that asks for nothing, to an approval, to a question. */
const HELLO = "Hello from the scripted bot.";
const HOSE = "The hose is on.";
const WATERED = "Watered the bed you chose.";

/** The bot's page, open on its main conversation, once its transcript has loaded. */
async function openBot(page: Page, bot: string, url = SHARED): Promise<void> {
  await page.goto(url);
  await botRow(page, bot).click();
  await expect(page.getByRole("button", { name: `${bot}. Show details.` })).toBeVisible();
  await expect(transcript(page).getByRole("heading", { level: 1 })).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

/** The transcript the viewer holds of `key`, once its record has come. */
const held = (viewer: Viewer, key: string) => viewer.state().transcripts[key];

/** Escape from the focused control: an "i" Tab opened is put away first (F-613), then Escape. */
async function escapeFromFocus(page: Page): Promise<void> {
  const active = page.locator(":focus");
  const name = (await active.getAttribute("aria-label")) ?? "";
  if ((await active.getAttribute("aria-expanded")) === "true" && name.startsWith("About ")) {
    await page.keyboard.press("Escape");
    await expect(active).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "open");
  }
  await page.keyboard.press("Escape");
}

test("the overlay drawer takes keyboard focus and gives it back, while a turn is writing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await seedBot(SHARED, "Agrimony");
  await openBot(page, "Agrimony");
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  if ((await page.locator(".shell").getAttribute("data-panel")) === "open") {
    await page.keyboard.press("Escape");
  }

  // Opened by the keyboard: focus moves into the drawer.
  await page.getByRole("button", { name: "Show work panel" }).focus();
  await page.keyboard.press("Enter");
  const close = page.getByRole("button", { name: "Close work panel" }).last();
  await expect(close).toBeFocused();
  // Tab never lands on anything the drawer covers.
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    const placement = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body) return { inConversation: false, covered: false };
      const rect = active.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        inConversation: active.closest(".conversation") !== null,
        covered: rect.width > 0 && hit !== null && hit !== active && !active.contains(hit),
      };
    });
    expect(placement, `focus after ${i + 1} tabs`).toEqual({
      inConversation: false,
      covered: false,
    });
  }
  // Escape closes the nearest thing open, then the drawer, and focus returns to the toggle.
  await escapeFromFocus(page);
  await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
  await expect(page.getByRole("button", { name: "Show work panel" })).toBeFocused();

  // The wide pane is page content: opening it keeps focus on the toggle.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Show work panel" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Hide work panel" })).toBeFocused();
  await page.getByRole("button", { name: "Hide work panel" }).click();
  // The turn went on under the drawer the whole time.
  await expect(page.getByRole("button", { name: "Stop Agrimony" })).toBeVisible();
  await page.getByRole("button", { name: "Stop Agrimony" }).click();
  await expect(page.getByRole("button", { name: "Stop Agrimony" })).toHaveCount(0);
});

test("the drawer is modal, and focus follows it across the docking width", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await seedBot(SHARED, "Betony");
  await openBot(page, "Betony");
  await send(page, "Say hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  if ((await page.locator(".shell").getAttribute("data-panel")) === "open") {
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "Show work panel" }).click();
  const work = page.getByTestId("work-panel");
  await expect(work).toHaveAttribute("role", "dialog");
  await expect(page.locator(".rail")).toHaveAttribute("inert", "");
  // Tab from the pane's last control returns to its first: the gear, just before Close.
  const close = page.getByRole("button", { name: "Close work panel" }).last();
  const gear = work.getByRole("button", { name: "Bot settings", exact: true });
  const last = work
    .locator('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
    .filter({ visible: true })
    .last();
  await last.focus();
  await page.keyboard.press("Tab");
  await expect(gear).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");

  // Docked at 1440px with focus in the conversation; narrowing moves focus to Close.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Show work panel" }).click();
  await expect(work).not.toHaveAttribute("role", "dialog");
  await transcript(page).focus();
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect(close).toBeFocused();
  // Widening again keeps the pane open, removes the role and moves nothing.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(work).toBeVisible();
  await expect(work).not.toHaveAttribute("role", "dialog");
  await expect(close).toBeFocused();
  await page.getByRole("button", { name: "Hide work panel" }).click();
});

test("a streamed turn does not pull a reader away from older messages", async ({ page }) => {
  const botId = await seedBot(SHARED, "Catmint");
  const other = await openViewer(SHARED);
  try {
    const key = await openMain(other, botId);
    for (let n = 1; n <= 8; n += 1) await sendFrom(other, key, `Note ${n}`);
    await expect
      .poll(() => held(other, key)?.items.filter((item) => item.role === "assistant").length)
      .toBe(8);
    await page.setViewportSize({ width: 1440, height: 700 });
    await openBot(page, "Catmint");
    await expect(said(page, HELLO)).toHaveCount(8);
    await transcript(page).evaluate((element) => (element.scrollTop = 0));

    // Another window starts a turn, which writes while this one reads the top.
    await sendFrom(other, key, "Please wait");
    await expect(said(page, "Working on it.")).toHaveCount(1);
    expect(await transcript(page).evaluate((element) => element.scrollTop)).toBe(0);
    await expect(page.getByTestId("jump-latest")).toBeVisible();

    await page.getByTestId("jump-latest").click();
    await expect(page.getByTestId("jump-latest")).toBeHidden();
    await expect
      .poll(() =>
        transcript(page).evaluate(
          (element) => element.scrollHeight - element.scrollTop - element.clientHeight < 2,
        ),
      )
      .toBe(true);
    await page.getByRole("button", { name: "Stop Catmint" }).click();
    await expect(page.getByRole("button", { name: "Stop Catmint" })).toHaveCount(0);
  } finally {
    other.close();
  }
});

test("F-323: work goes on after the page is closed, and reopening shows where it got to", async ({
  page,
  context,
}) => {
  const botId = await seedBot(SHARED, "Dittany");
  await openBot(page, "Dittany");
  await send(page, "Ask me a question");
  await expect(page.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
  await page.close();

  // Answered in another window while this one is closed: the turn goes on and ends there.
  const other = await openViewer(SHARED);
  try {
    const key = await openMain(other, botId);
    await expect.poll(() => held(other, key)?.questions.length).toBe(1);
    await other.call({
      type: "answerQuestion",
      key,
      questionId: held(other, key)!.questions[0]!.id,
      answers: { answer: [{ option: 0 }] },
    });
    await expect.poll(() => held(other, key)?.runs.map((run) => run.state)).toEqual(["completed"]);
  } finally {
    other.close();
  }

  const again = await context.newPage();
  await openBot(again, "Dittany");
  // The answer given elsewhere is the person's own message, under its question; no card is left.
  await expect(userRows(again)).toHaveText(["Ask me a question", "North bed"]);
  await expect(said(again, WATERED)).toHaveCount(1);
  await answeredAs(again, "Which bed should I water?", "North bed");
  await expect(botRow(again, "Dittany")).not.toHaveAccessibleName(/working|waiting/);
});

test("#8411: reopening a short chat shows what Allow approves and Review leaves it uncovered", async ({
  page,
}) => {
  await seedBot(SHARED, "Honeysuckle");
  await openBot(page, "Honeysuckle");
  await send(page, "approval");
  const card = page.getByTestId("approval-card");
  await expect(card).toBeVisible();
  await page.setViewportSize({ width: 450, height: 280 });
  await page.reload();
  const request = card.getByText("Turn on the hose?", { exact: true });
  await expect(request).toBeInViewport({ ratio: 1 });
  const header = await page.locator(".conversation-header").boundingBox();
  expect((await request.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  await transcript(page).evaluate((el) => (el.scrollTop = 0));
  await expect(page.getByTestId("jump-latest")).toBeVisible();
  await page.getByTestId("needs-you").getByRole("button", { name: "Review" }).click();
  await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeFocused();
  await expect(request).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("jump-latest")).toBeHidden();
  await card.getByRole("button", { name: "Deny" }).click();
  await expect(card.locator(".tag")).toHaveText("Denied");
});

test("F-323: a page closed while a turn waits, and opened again, shows the turn where it is, then how it ended", async ({
  page,
  context,
}) => {
  const botId = await seedBot(SHARED, "Eyebright");
  await openBot(page, "Eyebright");
  await send(page, "Ask for approval");
  await expect(page.getByTestId("approval-card")).toContainText("Turn on the hose?");
  await page.close();

  // Opened again: the turn is where it was, waiting on its approval.
  const again = await context.newPage();
  await openBot(again, "Eyebright");
  await expect(botRow(again, "Eyebright")).toHaveAccessibleName(/^Eyebright, waiting for you/);
  const card = again.getByTestId("approval-card");
  await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  await expect(said(again, HOSE)).toHaveCount(0);

  // Allowed in another window: this one shows how it ended.
  const other = await openViewer(SHARED);
  try {
    const key = await openMain(other, botId);
    await expect.poll(() => held(other, key)?.approvals.length).toBe(1);
    await other.call({
      type: "resolveApproval",
      key,
      approvalId: held(other, key)!.approvals[0]!.id,
      decision: "allow-once",
      expiresInDays: null,
    });
  } finally {
    other.close();
  }
  await expect(said(again, HOSE)).toHaveCount(1);
  await expect(card.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
  await expect(botRow(again, "Eyebright")).not.toHaveAccessibleName(/working|waiting/);
});

test("F-054 F-073: the host restarted under an open page: a finished turn once, the turn in flight said once to have stopped, with Continue and Review work, and the draft still there", async ({
  page,
  context,
}) => {
  // A host of its own on a port it keeps, written to a run record of its own: the restart
  // touches no other check's engine.
  const record = engineRecord();
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  let host: Awaited<ReturnType<typeof startEngineHost>> | null = null;
  try {
    host = await startEngineHost(record, staticDir);
    const port = Number(new URL(host.url).port);
    await seedBot(host.url, "Feverfew");
    await openBot(page, "Feverfew", host.url);
    await send(page, "Say hello");
    await expect(said(page, HELLO)).toHaveCount(1);
    await send(page, "Please wait");
    await expect(said(page, "Working on it.")).toBeVisible();
    await field(page).fill("Water the beds after this");

    await stopChild(host.child);
    host = null;
    host = await startEngineHost(record, staticDir, { port });
    // The new host's access, as its startup link gives it: the page reconnects by itself.
    const token = new URL(host.url).searchParams.get("token")!;
    await context.addCookies([
      { name: "clawtrate_access", value: token, url: new URL(host.url).origin },
    ]);

    // The turn in flight had its message and was answering: what it did is not known, so it says
    // once that it stopped, with Continue and Review work and never Try again.
    const restarted = transcript(page).getByText("Feverfew stopped when Clawtrate restarted.");
    await expect(restarted).toHaveCount(1, { timeout: 30_000 });
    await expect(transcript(page).getByText("no local Stop")).toHaveCount(0);
    const goOn = transcript(page).getByRole("button", { name: "Continue" });
    await expect(goOn).toHaveCount(1);
    await expect(transcript(page).getByRole("button", { name: "Review work" })).toHaveCount(1);
    await expect(transcript(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop Feverfew" })).toHaveCount(0);
    // Each message and reply once.
    await expect(userRows(page)).toHaveText(["Say hello", "Please wait"]);
    await expect(said(page, HELLO)).toHaveCount(1);
    await expect(said(page, "Working on it.")).toHaveCount(1);
    await expect(field(page)).toHaveValue("Water the beds after this");
    // The same page works on the new host: a message sent there is answered.
    await send(page, "Say hello again");
    await expect(said(page, HELLO)).toHaveCount(2);
    await expect(userRows(page)).toHaveText(["Say hello", "Please wait", "Say hello again"]);
    // Any message goes on: nothing offers to any more.
    await expect(goOn).toHaveCount(0);
  } finally {
    if (host) await stopChild(host.child);
    cleanUpEngine(record);
  }
});

test("#9527: Continue on a run the restart cut off, pressed in two windows, sends one message, and the bot answers it once", async ({
  page,
  context,
}) => {
  const record = engineRecord();
  const staticDir = process.env.CLAWTRATE_E2E_STATIC!;
  let host: Awaited<ReturnType<typeof startEngineHost>> | null = null;
  let other: Viewer | null = null;
  try {
    host = await startEngineHost(record, staticDir);
    const botId = await seedBot(host.url, "Tansy");
    await openBot(page, "Tansy", host.url);
    await send(page, "Please wait");
    await expect(said(page, "Working on it.")).toBeVisible();
    await stopChild(host.child);
    host = null;
    host = await startEngineHost(record, staticDir);
    await context.clearCookies();
    await openBot(page, "Tansy", host.url);
    const goOn = transcript(page).getByRole("button", { name: "Continue" });
    await expect(goOn).toBeEnabled({ timeout: 30_000 });
    // Nothing goes on by itself.
    await expect(userRows(page)).toHaveText(["Please wait"]);
    await expect(page.getByRole("button", { name: "Stop Tansy" })).toHaveCount(0);

    // The other window has its button too: both are pressed at once.
    other = await openViewer(host.url);
    const key = await openMain(other, botId);
    await expect.poll(() => held(other!, key)?.runs.length).toBe(1);
    const sendId = continueId(held(other, key)!.runs[0]!.id, 1);
    // Held, as the other press may take it away before this one lands: then that one was first.
    const button = (await goOn.elementHandle())!;
    const press = button.evaluate((each) => (each as HTMLElement).click());
    // Both windows share the host's one client, which gives the answer to one of them: what each
    // shows is the chat's own.
    const theirs = { type: "sendMessage", key, text: CONTINUE_TEXT, mode: "auto", sendId };
    void other.call({ ...theirs, attachmentIds: [] }).catch(() => {});
    await press;
    await expect(said(page, HELLO)).toHaveCount(1);
    await expect(userRows(page)).toHaveText(["Please wait", CONTINUE_TEXT]);
    await expect(goOn).toHaveCount(0);
    await expect.poll(() => held(other!, key)?.runs.length).toBe(2);
    expect(held(other, key)!.items.filter(({ role }) => role === "user")).toHaveLength(2);
    expect(held(other, key)!.outbox).toEqual([]);
  } finally {
    other?.close();
    if (host) await stopChild(host.child);
    cleanUpEngine(record);
  }
});

test("#1670: history longer than the engine's page shows its first message once read back, each message once", async ({
  page,
}) => {
  // The engine sends a followed task's newest 100 messages: 51 turns make 102.
  const botId = await seedBot(SHARED, "Galangal");
  const other = await openViewer(SHARED);
  try {
    const key = await openMain(other, botId);
    for (let n = 1; n <= 51; n += 1) await sendFrom(other, key, `Entry ${n}`);
    await expect
      .poll(() => held(other, key)?.items.filter((item) => item.role === "assistant").length, {
        timeout: 30_000,
      })
      .toBe(51);
  } finally {
    other.close();
  }
  await openBot(page, "Galangal");
  await expect(said(page, "Entry 51")).toBeVisible();
  // Read back as the reader scrolls to the top, until the first message is there.
  await expect(async () => {
    await transcript(page).evaluate((element) => (element.scrollTop = 0));
    await expect(said(page, "Entry 1")).toHaveCount(1, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  for (const n of [1, 2, 26, 50, 51]) await expect(said(page, `Entry ${n}`)).toHaveCount(1);
  await expect(userRows(page)).toHaveCount(51);
  await expect(said(page, HELLO)).toHaveCount(51);
});

test("#8937: a message over the limit comes back whole, with the limit and what to do", async ({
  page,
}) => {
  await seedBot(SHARED, "Teasel");
  await openBot(page, "Teasel");
  const long = "x".repeat(32_001);
  await field(page).fill(long);
  await field(page).press("Enter");
  await expect(
    page.getByText(
      "A message can have up to 32,000 characters. Shorten it, or add the text as a file.",
    ),
  ).toBeVisible();
  await expect(field(page)).toHaveValue(long);
  await expect(userRows(page)).toHaveCount(0);
});
