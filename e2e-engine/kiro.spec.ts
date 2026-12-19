// Kiro in the app, on an engine of its own (opencode-engine.ts) with scripted agents. Not on the
// computer, it is folded under More agents with the other agents that aren't there, both on the
// welcome and on What your bots run on; opened, its row shows its install line to copy, and once
// Check again finds it, it moves up into the list. Signed out, its row is listed, shows its sign-in
// to copy, and turns Ready at once on Check again, which always looks afresh. A bot made on it in New bot starts on Kiro's own
// model, answers, shows no Ask before changes (Kiro can't be held to it), and shows Kiro where
// Claude Code and Codex show: its Runs on row and sheet, Providers, and Usage, where one line says
// it reports no limits. With CLAWTRATE_KIRO_PICTURES set to a folder, each place is also saved
// there as pictures at 1440 and 390 wide in both themes.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { replyOf, startAcpEngine } from "./opencode-engine.ts";
import { settingsPage } from "./settings-page.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const PICTURES = process.env.CLAWTRATE_KIRO_PICTURES;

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
  const install = page
    .getByTestId("first-run")
    .locator('[data-agent="kiro"][data-state="not-found"]');
  if (await install.count()) await install.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${PICTURES}/${name}-dark-phone.png` });
  await page.setViewportSize(size);
  // Light, as the theme setting sets it on the root.
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const was = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  await theme("light");
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-light-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  if (await install.count()) await install.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${PICTURES}/${name}-light-phone.png` });
  await page.setViewportSize(size);
  await theme(was);
}

/** A bot made from first run's Start, on the subscription `account`; `chosen` sees it chosen. */
async function makeBot(
  page: Page,
  name: string,
  account: string,
  chosen: (choice: Locator) => Promise<void> = async () => {},
) {
  await page.getByTestId("first-run").getByRole("button", { name: "Start" }).click();
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the notes in order.");
  const choice = dialog.locator(`[data-value="${account}"]`);
  await choice.click();
  await chosen(choice);
  await dialog.getByTestId("create").click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

const LEAD = "Your bots run on an agent you already have, on your own plan.";
const NOT_YET = "Not on this Mac yet. Install it with this command, then press Check again.";

test("F-757: not on the computer, Kiro is folded under More agents on the welcome, and opens with its install line", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "not-found");
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.getByText(LEAD)).toBeVisible();
    await expect(first.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await expect(first.locator('[data-agent="kiro"]')).toHaveCount(0);
    const more = first.getByRole("button", { name: "More agents" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await picture(page, "more-agents-closed");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // Folded in their fixed order, after the agents listed.
    const rows = first.locator("[data-agent]");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "opencode");
    await expect(rows.nth(3)).toHaveAttribute("data-agent", "kiro");
    const row = first.locator('[data-agent="kiro"]');
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.locator("code")).toHaveText("curl -fsSL https://cli.kiro.dev/install | bash");
    await picture(page, "more-agents-open");
    await more.click();
    await expect(first.locator('[data-agent="kiro"]')).toHaveCount(0);
    await more.click();
    engine.set("signed-out");
    await row.getByRole("button", { name: "Check again" }).click();
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(row).not.toHaveAttribute("data-fold");
    await expect(row.locator("code")).toHaveText("kiro-cli login");
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "kiro");
    await more.click();
    await expect(row).toBeVisible();
    await picture(page, "welcome-installed");
  } finally {
    await engine.close();
  }
});

test("F-757: signed out, Kiro's row shows its own sign-in to run, and Check again finds it signed in at once", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "signed-out");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="kiro"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(
      row.getByText("Not signed in yet. Sign in with this command, then press Check again."),
    ).toBeVisible();
    await expect(row.locator("code")).toHaveText("kiro-cli login");
    await expect(row.getByRole("button", { name: "Copy" })).toBeVisible();
    await picture(page, "first-run-signed-out");
    // Signed in a moment later: a press looks afresh, never answered from the look just made.
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your Kiro plan")).toBeVisible();
    await expect(row.getByText("Ready", { exact: true })).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-ready");
  } finally {
    await engine.close();
  }
});

test("F-757: not on the computer, Kiro's row in What your bots run on is under More agents, shows its install line, and moves up once Check again finds it", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "not-found");
  try {
    await engine.open(page);
    // Past the first run: a bot on Claude Code.
    await makeBot(page, "Wren", "claude:claude");
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    await expect(page.getByTestId("bot-ask-first")).toBeVisible();
    await picture(page, "claude-settings");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Machines", exact: true }).click();
    // This Mac's own page, where what the bots run on opens again.
    await page.getByText(/Bots here work while this Mac is on/).click();
    await settings.locator('[data-page="agents"]').first().click();
    const agentsPage = page.getByTestId("first-run");
    await agentsPage.getByRole("button", { name: "More agents" }).click();
    const row = agentsPage.locator('[data-agent="kiro"]');
    await expect(row).toHaveAttribute("data-fold", "in");
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.locator("code")).toHaveText("curl -fsSL https://cli.kiro.dev/install | bash");
    // The engine never runs it: there is no Set up.
    await expect(row.getByRole("button", { name: "Set up" })).toHaveCount(0);
    await picture(page, "agents-not-installed");
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    // Found: it moves up into the list, before More agents, which keeps OpenCode.
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row).not.toHaveAttribute("data-fold");
    const rows = agentsPage.locator("[data-agent]");
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "kiro");
    await expect(agentsPage.getByTestId("more-agents")).toBeVisible();
    await expect(row).toHaveCount(1);
    await expect(row.getByText("Your Kiro plan")).toBeVisible();
    await picture(page, "agents-found");
  } finally {
    await engine.close();
  }
});

test("F-756: a bot made on Kiro starts on its own model, answers, has no Ask before changes, and shows Kiro in Runs on, Providers and Usage", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "ready");
  try {
    await engine.open(page);
    await makeBot(page, "Kip", "kiro:kiro", async (choice) => {
      await expect(choice).toContainText("Through Kiro on this Mac.");
      await picture(page, "new-bot");
    });

    // Its first message runs on Kiro's own model, with no permission mode.
    await expect(
      page.getByTestId("transcript").getByText(replyOf("kiro"), { exact: true }),
    ).toBeVisible();
    expect(engine.opened.filter((each) => each.agent === "kiro")).toContainEqual({
      agent: "kiro",
      model: "auto",
    });

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const tab = page.getByTestId("bot-settings");
    const runsOn = tab.locator('[data-bs="subscription"]');
    await expect(runsOn).toHaveAccessibleName(/^Runs on, Kiro\b/);
    // Kiro can't be held to ask first: the setting isn't there.
    await expect(tab.getByTestId("bot-ask-first")).toHaveCount(0);
    await picture(page, "bot-settings");
    await runsOn.click();
    const sheet = page.getByTestId("runs-on");
    await expect(sheet.locator('[data-account="kiro:kiro"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await picture(page, "runs-on-sheet");
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await expect(page.getByTestId("providers").locator('[data-account="kiro:kiro"]')).toHaveCount(
      1,
    );
    await expect(page.getByTestId("providers")).toContainText("Kiro");
    await picture(page, "providers");
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    // One line, and no "No limits reported" above it; OpenCode, not on this Mac, isn't named.
    const never = page.getByTestId("limit-never");
    await expect(never).toHaveText("Kiro doesn't report its limits.");
    await expect(never.locator("progress, [role=progressbar], .c-bar")).toHaveCount(0);
    await expect(page.getByTestId("limits-none")).toHaveCount(0);
    await picture(page, "usage");
  } finally {
    await engine.close();
  }
});
