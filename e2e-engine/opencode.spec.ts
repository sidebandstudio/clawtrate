// OpenCode in the app, on an engine of its own (opencode-engine.ts). First run lists it only once it
// is on the computer; signed out, or not on the computer, its row says what to run, shows that
// command with Copy, and turns Ready on Check again once it is so, however soon after the last look.
// A bot made on it in New bot starts on OpenCode's own default model, answers, and shows OpenCode
// where Claude Code and Codex show: its Runs on row and sheet, Providers, and Usage, where one line
// says it reports no limits. With
// CLAWTRATE_OPENCODE_PICTURES set to a folder, each place is also saved there as pictures: dark at
// 1440 wide and at phone width, and light.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { REPLY, startAcpEngine, startOpenCodeEngine } from "./opencode-engine.ts";
import { settingsPage } from "./settings-page.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const PICTURES = process.env.CLAWTRATE_OPENCODE_PICTURES;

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

const NOT_YET = "Not on this Mac yet. Install it with this command, then press Check again.";

test("F-753: first run lists OpenCode only once it is on the computer", async ({ page }) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await expect(first.locator('[data-agent="codex"]')).toHaveAttribute("data-state", "ready");
    // Not on the computer: folded under More agents, which starts closed.
    await expect(first.locator('[data-agent="opencode"]')).toHaveCount(0);
    await expect(first.getByRole("button", { name: "More agents" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await picture(page, "first-run-not-installed");
  } finally {
    await engine.close();
  }
});

test("F-753: signed out, OpenCode's row shows its own sign-in to run, and Check again finds it signed in", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("signed-out");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(
      row.getByText("Not signed in yet. Sign in with this command, then press Check again."),
    ).toBeVisible();
    await expect(row.locator("code")).toHaveText("opencode auth login");
    await expect(row.getByRole("button", { name: "Copy" })).toBeVisible();
    await picture(page, "first-run-signed-out");
    // Signed in at once: Check again looks afresh, however recent the last look.
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your providers in OpenCode")).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-ready");
  } finally {
    await engine.close();
  }
});

test("F-753: not on the computer, OpenCode's row in What your bots run on shows its install line, and Check again finds it", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    await engine.open(page);
    // Past the first run: a bot on Claude Code.
    await makeBot(page, "Wren", "claude:claude");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    // Not installed, Usage says nothing of OpenCode.
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    await expect(page.getByTestId("limits")).toBeVisible();
    await expect(page.getByTestId("limit-never")).toHaveCount(0);
    await expect(page.getByTestId("limits")).not.toContainText("OpenCode");
    await picture(page, "usage-not-installed");
    await settings.getByRole("button", { name: "Machines", exact: true }).click();
    // This Mac's own page, where what the bots run on opens again.
    await page.getByText(/Bots here work while this Mac is on/).click();
    await settings.locator('[data-page="agents"]').first().click();
    // Not on the computer, its row is under More agents.
    await page.getByTestId("first-run").getByRole("button", { name: "More agents" }).click();
    const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.getByText(NOT_YET)).toBeVisible();
    await expect(row.locator("code")).toHaveText("npm install -g opencode-ai@1");
    // The engine never runs it: there is no Set up.
    await expect(row.getByRole("button", { name: "Set up" })).toHaveCount(0);
    await picture(page, "agents-not-installed");
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    // Found, it moves up out of More agents.
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row).not.toHaveAttribute("data-fold");
  } finally {
    await engine.close();
  }
});

test("F-754: a bot made on OpenCode starts on its own model, answers, and shows OpenCode in Runs on, Providers and Usage", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("ready");
  try {
    await engine.open(page);
    await makeBot(page, "Otto", "opencode:opencode", async (choice) => {
      await expect(choice).toContainText("Through OpenCode on this Mac.");
      await picture(page, "new-bot");
    });

    // Its first message runs on OpenCode's own default, asking nothing for a model first.
    await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
    expect(engine.opened.filter((each) => each.agent === "opencode")).toContainEqual({
      agent: "opencode",
      model: "bravo/large",
      permissionMode: "full-access",
    });

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const runsOn = page.getByTestId("bot-settings").locator('[data-bs="subscription"]');
    await expect(runsOn).toHaveAccessibleName(/^Runs on, OpenCode\b/);
    await picture(page, "runs-on-row");
    await runsOn.click();
    const sheet = page.getByTestId("runs-on");
    await expect(sheet.locator('[data-account="opencode:opencode"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await picture(page, "runs-on-sheet");
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await expect(page.getByTestId("providers")).toContainText("OpenCode");
    await picture(page, "providers");
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    const never = page.getByTestId("limit-never");
    // One line, and no "No limits reported" above it.
    await expect(never).toHaveText("OpenCode doesn't report its limits.");
    await expect(never.locator("progress, [role=progressbar], .c-bar")).toHaveCount(0);
    await expect(page.getByTestId("limits-none")).toHaveCount(0);
    await picture(page, "usage");
  } finally {
    await engine.close();
  }
});

for (const place of ["first run", "settings"] as const) {
  test("F-753: copy Windows OpenCode commands and check again in " + place, async ({ page }) => {
    const engine = await startAcpEngine("opencode", "not-found", "win32");
    try {
      const copied: string[] = [];
      await page.exposeFunction("copyCommand", (line: string) => copied.push(line));
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: Reflect.get(window, "copyCommand") },
        });
      });
      await engine.open(page);
      if (place === "settings") {
        await makeBot(page, "Wren", "claude:claude");
        await page.keyboard.press("ControlOrMeta+,");
        const settings = settingsPage(page);
        await settings.getByRole("button", { name: "Machines", exact: true }).click();
        await page.getByText("Bots here work while this PC is on.").click();
        await settings.locator('[data-page="agents"]').first().click();
      }
      const first = page.getByTestId("first-run");
      await first.getByRole("button", { name: "More agents" }).click();
      const row = first.locator('[data-agent="opencode"]');
      for (const [state, line, next] of [
        ["not-found", "npm.cmd install -g opencode-ai@1", "signed-out"],
        ["not-signed-in", "opencode.cmd auth login", "ready"],
      ] as const) {
        await expect(row).toHaveAttribute("data-state", state);
        await expect(row.locator("code")).toHaveText(line);
        await row.getByRole("button", { name: "Copy" }).click();
        await expect.poll(() => copied.at(-1)).toBe(line);
        engine.set(next);
        await row.getByRole("button", { name: "Check again" }).click();
      }
      await expect(row).toHaveAttribute("data-state", "ready");
      await expect(row.locator("code")).toHaveCount(0);
    } finally {
      await engine.close();
    }
  });
}
