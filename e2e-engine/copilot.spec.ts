// GitHub Copilot in the app, on an engine of its own (opencode-engine.ts) with scripted agents,
// offered there through the development switch as no released build offers it yet. Not on the
// computer, it is folded under More agents with the other agents that aren't there, both on the
// welcome and on What your bots run on; opened, its row has Set up, and once
// installed it moves up into the list. Signed out, its row is listed, opens its sign-in page and
// turns Ready by itself. A bot made on it in New bot starts on Copilot's
// own model and answers; it shows no Ask before changes, which waits until Copilot's asking is
// checked on the real program; it shows GitHub Copilot where the other agents show: its Runs on row and sheet, Subscriptions, and Your plan, where one
// line says it reports no limits. A message whose first word is a slash command is refused by the
// engine in its own words, its words stay in the field, and nothing reaches the agent. With
// CLAWTRATE_COPILOT_PICTURES set to a folder, each place is also saved there as pictures: dark at
// 1440 wide and at phone width, and light.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { replyOf, startAcpEngine } from "./opencode-engine.ts";
import { settingsPage } from "./settings-page.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const PICTURES = process.env.CLAWTRATE_COPILOT_PICTURES;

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

/** The place as it is now, saved when pictures are asked for. */
async function picture(page: Page, name: string) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-dark-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-dark-phone.png` });
  await page.setViewportSize(size);
  // Light, as the theme setting sets it on the root.
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const was = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  await theme("light");
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-light-1440.png` });
  await theme(was);
}

/**
 * A bot made from the first run, on the subscription `account`, asked one first request;
 * `chosen` sees it chosen.
 */
async function makeBot(
  page: Page,
  name: string,
  account: string,
  chosen: (choice: Locator) => Promise<void> = async () => {},
) {
  await page
    .getByTestId("first-run")
    .getByRole("button", { name: "Set up your first bot" })
    .click();
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the notes in order.");
  const choice = dialog.locator(`[data-value="${account}"]`);
  await choice.click();
  await chosen(choice);
  // A first request with Create and ask, so the bot answers once as it opens (#3734).
  await dialog.getByRole("textbox", { name: "First request" }).fill("Say hello.");
  await dialog.getByRole("button", { name: "Create and ask" }).click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

const LEAD = "Your first bot runs on Codex. Clawtrate keeps its chats on this Mac.";
const NOT_YET = "Not on this Mac.";
const SLASH = "Copilot bots don't take slash commands. Start your message with a word.";

test("not on the computer, GitHub Copilot is folded under More agents on the welcome, and opens with Set up", async ({
  page,
}) => {
  const engine = await startAcpEngine("copilot", "not-found");
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.getByText(LEAD)).toBeVisible();
    await expect(first.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await expect(first.locator('[data-agent="copilot"]')).toHaveCount(0);
    const more = first.getByRole("button", { name: "More agents" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await picture(page, "more-agents-closed");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // Folded in their fixed order, after the agents listed.
    const rows = first.locator("[data-agent]");
    await expect(rows).toHaveCount(7);
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "opencode");
    await expect(rows.nth(3)).toHaveAttribute("data-agent", "kiro");
    await expect(rows.nth(4)).toHaveAttribute("data-agent", "copilot");
    await expect(rows.nth(5)).toHaveAttribute("data-agent", "pi");
    await expect(rows.nth(6)).toHaveAttribute("data-agent", "antigravity");
    const row = first.locator('[data-agent="copilot"]');
    await expect(row.getByText("GitHub Copilot")).toBeVisible();
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.getByRole("button", { name: "Set up" })).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "more-agents-open");
    await more.click();
    await expect(first.locator('[data-agent="copilot"]')).toHaveCount(0);
  } finally {
    await engine.close();
  }
});

test("signed out, GitHub Copilot's row opens its sign-in page, and turns Ready by itself", async ({
  page,
}) => {
  const engine = await startAcpEngine("copilot", "signed-out");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="copilot"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(
      row.getByText("Needs a GitHub account with Copilot, free or paid. Not signed in.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-signed-out");
    await row.getByRole("button", { name: "Sign in" }).click();
    await expect(row.getByText("GitHub Copilot is signing you in")).toBeVisible();
    await expect(row.getByRole("button", { name: "Cancel" })).toBeVisible();
    await picture(page, "first-run-signing-in");
    // Done in the browser: the row turns by itself.
    engine.set("ready");
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your Copilot plan")).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-ready");
  } finally {
    await engine.close();
  }
});

test("not on the computer, GitHub Copilot's row in What your bots run on is under More agents, and moves up once Set up has installed it, with its sign-in next", async ({
  page,
}) => {
  const engine = await startAcpEngine("copilot", "not-found");
  try {
    await engine.open(page);
    // Past the first run: a bot on Claude Code.
    await makeBot(page, "Wren", "claude:claude");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Computers", exact: true }).click();
    // This Mac's own page, where what the bots run on opens again.
    await page.getByText("This device").click();
    await settings.locator('[data-page="agents"]').first().click();
    const agentsPage = page.getByTestId("first-run");
    await agentsPage.getByRole("button", { name: "More agents" }).click();
    const row = agentsPage.locator('[data-agent="copilot"]');
    await expect(row).toHaveAttribute("data-fold", "in");
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "agents-not-installed");
    await row.getByRole("button", { name: "Set up" }).click();
    // Installed: it moves up into the list, before More agents, which keeps OpenCode, Kiro, pi and
    // Antigravity.
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    // Its next step is there, still open.
    await expect(
      row.getByText("GitHub Copilot opens its sign-in page in your browser."),
    ).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "agents-installed");
    await row.getByRole("button", { name: "Sign in" }).click();
    engine.set("ready");
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row).not.toHaveAttribute("data-fold");
    const rows = agentsPage.locator("[data-agent]");
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "copilot");
    await expect(agentsPage.getByTestId("more-agents")).toBeVisible();
    await picture(page, "agents-found");
  } finally {
    await engine.close();
  }
});

test("a bot made on GitHub Copilot starts on its own model, answers, has no Ask before changes yet, and shows Copilot in Runs on, Subscriptions and Your plan", async ({
  page,
}) => {
  const engine = await startAcpEngine("copilot", "ready");
  try {
    await engine.open(page);
    await makeBot(page, "Cora", "copilot:copilot", async (choice) => {
      await expect(choice).toContainText("GitHub Copilot");
      await picture(page, "new-bot");
    });

    // Its first message runs on Copilot's own model.
    await expect(
      page.getByTestId("transcript").getByText(replyOf("copilot"), { exact: true }),
    ).toBeVisible();
    expect(engine.opened.filter((each) => each.agent === "copilot")[0]).toMatchObject({
      agent: "copilot",
      model: "auto",
    });

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const tab = page.getByTestId("bot-settings");
    const runsOn = tab.locator('[data-bs="subscription"]');
    await expect(runsOn).toHaveAccessibleName(/^Runs on, GitHub Copilot\b/);
    // Not offered until Copilot's asking is checked on the real program: the setting isn't there.
    await expect(tab.getByTestId("bot-ask-first")).toHaveCount(0);
    // Its daily run limit is the engine's own, whatever the agent, so Permissions holds that alone.
    await expect(tab.getByText("Permissions", { exact: true })).toBeVisible();
    await expect(tab.getByTestId("bot-run-limit")).toBeVisible();
    await picture(page, "bot-settings");

    await runsOn.click();
    const sheet = page.getByTestId("runs-on");
    await expect(sheet.locator('[data-account="copilot:copilot"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await picture(page, "runs-on-sheet");
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await expect(page.getByTestId("providers")).toContainText("GitHub Copilot");
    await picture(page, "providers");
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    // One line, and no "No limits reported" above it; OpenCode, Kiro, pi and Antigravity, not on
    // this Mac, aren't named.
    const never = page.getByTestId("limit-never");
    await expect(never).toHaveText("GitHub Copilot doesn't report its limits.");
    await expect(never.locator("progress, [role=progressbar], .c-bar")).toHaveCount(0);
    await expect(page.getByTestId("limits-none")).toHaveCount(0);
    await picture(page, "usage");
  } finally {
    await engine.close();
  }
});

test("a message to a GitHub Copilot bot whose first word is a slash command is refused in the engine's words, its words stay, and nothing reaches the agent", async ({
  page,
}) => {
  const engine = await startAcpEngine("copilot", "ready");
  try {
    await engine.open(page);
    await makeBot(page, "Cora", "copilot:copilot");
    await expect(
      page.getByTestId("transcript").getByText(replyOf("copilot"), { exact: true }),
    ).toBeVisible();
    const sessions = engine.opened.length;
    const field = page.getByTestId("composer-input");
    await field.fill("/allow-all");
    await field.press("Enter");
    await expect(page.getByRole("group", { name: "Notifications" })).toContainText(SLASH);
    await expect(field).toHaveValue("/allow-all");
    await picture(page, "slash-refused");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("/allow-all", { exact: true })).toHaveCount(0);
    expect(engine.opened.length).toBe(sessions);
    // A message that starts with a path goes as written, and is answered.
    await field.fill("/etc/hosts has a bad line");
    await field.press("Enter");
    await expect(transcript.getByText("/etc/hosts has a bad line", { exact: true })).toBeVisible();
    await expect(transcript.getByText(replyOf("copilot"), { exact: true })).toHaveCount(2);
    await expect(field).toHaveValue("");
  } finally {
    await engine.close();
  }
});
