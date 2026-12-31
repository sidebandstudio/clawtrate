// Settings › Notifications in the fixture mode: this Mac's switch and quiet hours, each bot's own
// switch, and, on the engine, where the iPhone keeps its own. The fixture's host is a stand-in
// (`notify=`): no system notification is shown.
import { test, type Locator, type Page } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

/** The page, opened from Settings' list. */
async function notificationsPage(
  page: Page,
  notify: string,
  engine = true,
  more = "",
  theme: Theme = "dark",
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&notify=${notify}${more}`,
    theme,
  );
  if (engine) await onEngine(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Notifications", exact: true }).click();
  const shown = settings.getByTestId("notifications-page");
  await expect(shown).toBeVisible();
  return shown;
}

/** The bots the host stand-in keeps off. */
const keptOff = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateNotifications: { get(): Promise<{ off: string[] }> } }
    ).clawtrateNotifications
      .get()
      .then((kept) => kept.off),
  );

/** How often the page asked the engine for its paired devices. */
const askedPaired = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
      ).clawtrateFixture.sent.filter((command) => command.type === "pairedDevices").length,
  );

test.describe("Settings › Notifications", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: this Mac, its quiet hours, each bot's own switch and the iPhone, under their headings", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "bot-off");
    await expect(shown.locator(".sp-group-head h4")).toHaveText([
      "This Mac",
      "Bots",
      "Your iPhone",
    ]);
    await expect(shown.getByRole("switch", { name: "Notifications on this Mac" })).toBeVisible();
    await expect(shown.getByRole("switch", { name: "Quiet hours" })).toBeVisible();
    const bots = shown.getByRole("group", { name: "Bots" });
    await expect(bots.getByRole("switch", { name: "Otto" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    // Every other bot's is on, as a new bot's is.
    const all = await bots.getByRole("switch").count();
    expect(all).toBeGreaterThan(1);
    await expect(bots.locator('[role="switch"][aria-checked="true"]')).toHaveCount(all - 1);
    // The iPhone keeps its own: a line that says where, and nothing to press here.
    const iphone = shown.getByTestId("notify-iphone");
    await expect(iphone).toContainText("Phone notifications");
    await expect(iphone).toContainText("You control these notifications on your iPhone.");
    await expect(iphone.getByRole("button")).toHaveCount(0);
  });

  test("#5506: each bot's row says its label under its name", async ({ page }) => {
    const shown = await notificationsPage(page, "quiet");
    const row = (name: string) =>
      shown.getByTestId("notify-bots").locator(".sp-row", { hasText: name });
    await expect(row("Pip").locator(".sp-line")).toHaveText("planning");
    await expect(row("Otto").locator(".sp-line")).toHaveText("home server operations");
  });

  test("#5276: with an iPhone paired, quiet hours say that they leave it out", async ({ page }) => {
    const shown = await notificationsPage(page, "quiet");
    const line = shown.locator("#quiet-hours-line");
    await expect(line).toHaveText(
      "Pause notifications during these hours. Quiet hours here don't apply to your iPhone.",
    );
    // Off on this Mac, that is all the line says.
    await shown.getByRole("switch", { name: "Notifications on this Mac" }).click();
    await expect(line).toHaveText("Notifications are off on this Mac.");
  });

  test("#4658: a bot's switch here is the one its settings keep, on and off by keyboard", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "bot-off");
    const otto = shown.getByRole("switch", { name: "Otto" });
    await otto.focus();
    await page.keyboard.press("Space");
    await expect(otto).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("b-announcer")).toHaveText("Notifications on for Otto");
    await expect.poll(() => keptOff(page)).toEqual([]);
    await page.keyboard.press("Space");
    await expect(otto).toHaveAttribute("aria-checked", "false");
    await expect.poll(() => keptOff(page)).toEqual(["otto"]);
  });

  test("#4658: off on this Mac, each bot keeps its value and shows disabled, said once", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "bot-off");
    await shown.getByRole("switch", { name: "Notifications on this Mac" }).click();
    const otto = shown.getByRole("switch", { name: "Otto" });
    await expect(otto).toBeDisabled();
    await expect(otto).toHaveAttribute("aria-checked", "false");
    await expect(otto).toHaveAccessibleDescription(
      "home server operations Notifications are off on this Mac.",
    );
    await expect(shown.getByText("Notifications are off on this Mac.")).toHaveCount(1);
  });

  test("#4658: on a gateway the iPhone has no row", async ({ page }) => {
    const shown = await notificationsPage(page, "on", false, "&gateway=on");
    await expect(shown.locator(".sp-group-head h4")).toHaveText(["This Mac", "Bots"]);
    await expect(shown.getByTestId("notify-iphone")).toHaveCount(0);
  });

  for (const [paired, said] of [
    ["none", "no device paired"],
    ["mac", "only another Mac paired"],
  ] as const)
    test(`#4658: on an engine with ${said}, no iPhone group`, async ({ page }) => {
      const shown = await notificationsPage(page, "on", true, `&paired=${paired}`);
      // The list was asked for, so the group's absence is its answer.
      await expect.poll(() => askedPaired(page)).toBeGreaterThan(0);
      await expect(shown.locator(".sp-group-head h4")).toHaveText(["This Mac", "Bots"]);
      await expect(shown.getByTestId("notify-iphone")).toHaveCount(0);
      await expect(shown.locator("#quiet-hours-line")).not.toContainText("iPhone");
    });

  test("#4658: the gateway's own bot isn't listed while Show the gateway's own bot is off", async ({
    page,
  }) => {
    const bots = (shown: Locator) => shown.getByRole("group", { name: "Bots" });
    const hidden = await notificationsPage(page, "on", false, "&gateway=on");
    await expect(bots(hidden).getByRole("switch", { name: "Juniper" })).toBeVisible();
    await expect(bots(hidden).getByRole("switch", { name: "main", exact: true })).toHaveCount(0);
    const shown = await notificationsPage(page, "on", false, "&gateway=on&gatewaybot=on");
    await expect(bots(shown).getByRole("switch", { name: "main", exact: true })).toBeVisible();
  });

  test("#4658: a bot's switch that couldn't be kept says so under that bot's row", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "failing");
    const otto = shown.getByRole("switch", { name: "Otto" });
    await otto.click();
    const said = shown.getByTestId("notify-bots").getByRole("alert");
    await expect(said).toHaveCount(1);
    await expect(said).toContainText("Couldn't keep this for Otto");
    await expect(otto).toHaveAttribute("aria-checked", "true");
    // Right under Otto's row.
    const row = (await otto.boundingBox())!;
    const line = (await said.boundingBox())!;
    expect(line.y).toBeGreaterThan(row.y);
    expect(line.y - (row.y + row.height)).toBeLessThan(40);
  });
});

// Tall enough for the whole page.
for (const size of [{ ...WIDE, height: 1300 }, PHONE])
  for (const theme of THEMES)
    test.describe(`Settings › Notifications at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#4658: the page at ${size.name}, ${theme}`, async ({ page }) => {
        const shown = await notificationsPage(page, "quiet", true, "", theme);
        await shown.getByRole("heading", { name: "This Mac" }).scrollIntoViewIfNeeded();
        await picture(page, `settings-page-notifications-${theme}-${size.name}.png`);
      });
    });
