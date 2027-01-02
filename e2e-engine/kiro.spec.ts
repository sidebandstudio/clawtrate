// Kiro in the app, on an engine of its own (opencode-engine.ts) with scripted agents. Not on the
// computer, it is folded under More agents with the other agents that aren't there, both on the
// welcome and on What your bots run on; opened, its row has Set up, and once
// installed it moves up into the list. Signed out, its row is listed, asks for the kind of account,
// signs in with a code on its page and turns Ready by itself. A bot made on it in New bot starts on Kiro's own
// model, answers, says that Kiro decides itself about Ask before changes, and shows Kiro where
// Claude Code and Codex show: its Runs on row and sheet, Subscriptions, and Your plan, where one line says
// it reports no limits. With CLAWTRATE_KIRO_PICTURES set to a folder, each place is also saved
// there as pictures: dark at 1440 wide and at phone width, and light.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { DEVICE, replyOf, startAcpEngine } from "./opencode-engine.ts";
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

test("F-757: not on the computer, Kiro is folded under More agents on the welcome, and opens with Set up", async ({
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
    await expect(rows).toHaveCount(6);
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "opencode");
    await expect(rows.nth(3)).toHaveAttribute("data-agent", "kiro");
    await expect(rows.nth(4)).toHaveAttribute("data-agent", "pi");
    await expect(rows.nth(5)).toHaveAttribute("data-agent", "antigravity");
    const row = first.locator('[data-agent="kiro"]');
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.getByRole("button", { name: "Set up" })).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "more-agents-open");
    await more.click();
    await expect(first.locator('[data-agent="kiro"]')).toHaveCount(0);
  } finally {
    await engine.close();
  }
});

test("F-757: signed out, Kiro's row signs in with a code on its page, and turns Ready by itself", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "signed-out");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="kiro"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(
      row.getByText("Needs a Kiro account, free or paid. Not signed in.", { exact: true }),
    ).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-signed-out");
    // On this Mac too it goes by a code, for the kind of account chosen.
    await row.getByRole("button", { name: "Sign in" }).click();
    await expect(row.getByText("How do you sign in to Kiro?")).toBeVisible();
    expect(engine.asked).toEqual([]);
    await picture(page, "first-run-account");
    await row.getByRole("button", { name: "Google" }).click();
    await expect(row.getByText("Enter this code on Amazon's page.")).toBeVisible();
    await expect(row.locator("code")).toHaveText(DEVICE.code);
    expect(engine.asked).toEqual(["google"]);
    await expect(row.getByRole("link", { name: "Open the page" })).toHaveAttribute(
      "href",
      DEVICE.url,
    );
    await picture(page, "first-run-code");
    // Done on that page: the row turns by itself.
    engine.set("ready");
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your Kiro plan")).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-ready");
  } finally {
    await engine.close();
  }
});

test("F-757: not on the computer, Kiro's row in What your bots run on is under More agents, and moves up once Set up has installed it, with its sign-in next", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "not-found");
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
    const row = agentsPage.locator('[data-agent="kiro"]');
    await expect(row).toHaveAttribute("data-fold", "in");
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "agents-not-installed");
    await row.getByRole("button", { name: "Set up" }).click();
    // Installed: it moves up into the list, before More agents, which keeps OpenCode and pi.
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    // Its next step is there, still open: no code before an account is chosen.
    await expect(
      row.getByText("Sign in with a code on Amazon's page, which Kiro uses."),
    ).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "agents-installed");
    await row.getByRole("button", { name: "AWS Builder ID" }).click();
    await expect(row.locator("code")).toHaveText(DEVICE.code);
    engine.set("ready");
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row).not.toHaveAttribute("data-fold");
    const rows = agentsPage.locator("[data-agent]");
    await expect(rows.nth(2)).toHaveAttribute("data-agent", "kiro");
    await expect(agentsPage.getByTestId("more-agents")).toBeVisible();
    await picture(page, "agents-found");
  } finally {
    await engine.close();
  }
});

test("F-756: a bot made on Kiro starts on its own model, answers, says Kiro decides itself when it asks, and shows Kiro in Runs on, Subscriptions and Your plan", async ({
  page,
}) => {
  const engine = await startAcpEngine("kiro", "ready");
  try {
    await engine.open(page);
    await makeBot(page, "Kip", "kiro:kiro", async (choice) => {
      await expect(choice).toContainText("Kiro");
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
    // Kiro can't be held to ask first: a line says so in the setting's place.
    await expect(tab.getByTestId("bot-ask-first")).toHaveCount(0);
    await expect(tab.getByTestId("bot-decides-itself")).toHaveText(
      "Ask before changesKiro decides this itself.",
    );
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
