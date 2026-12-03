// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5), in the
// fixture: every setting grouped, a search, a choice's options open, a number changed with Set and
// one out of range, a choice and a number whose change restarts OpenClaw waiting in the foot, and
// the part read-only without admin. Dark, at the widest desktop size and at phone width: light
// differs only in colour. Every value is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin&version=2026.11.12`;

/** Settings, on OpenClaw, on its All OpenClaw settings tab. */
async function allSettings(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "OpenClaw", exact: true }).click();
  await settings.getByRole("tab", { name: "All OpenClaw settings" }).click();
  await expect(page.getByTestId("all-setting").first()).toBeVisible();
}

/** A choice's options, open. */
async function choiceOpen(page: Page) {
  await allSettings(page);
  await page.getByTestId("all-discovery-mdns-mode-control").click();
  await expect(page.getByRole("menuitemradio", { name: "minimal" })).toBeVisible();
}

/** The number's field changed, its Set beside it, nothing sent. */
async function numberChanged(page: Page) {
  await allSettings(page);
  await page.getByTestId("all-media-maxSizeMb-control").fill("40");
  await expect(page.getByTestId("all-media-maxSizeMb-set")).toBeVisible();
}

/** A number out of range, sent with Enter: the line under it, nothing sent. */
async function numberOutOfRange(page: Page) {
  await allSettings(page);
  await page.getByTestId("all-media-maxSizeMb-control").fill("900");
  await page.getByTestId("all-media-maxSizeMb-control").press("Enter");
  await expect(page.getByText("Use a number from 1 to 500. Nothing was changed.")).toBeVisible();
}

/** Two changes that restart OpenClaw, made with the part's own choice and number. */
async function twoWaiting(page: Page) {
  await choiceOpen(page);
  await page.getByRole("menuitemradio", { name: "minimal" }).click();
  await page.getByTestId("all-media-maxSizeMb-control").fill("40");
  await page.getByTestId("all-media-maxSizeMb-control").press("Enter");
  await expect(page.getByTestId("settings-foot")).toContainText("2 changes");
  // The waiting number in view above the foot.
  await page
    .getByTestId("all-setting")
    .filter({ hasText: "Largest file a bot takes" })
    .evaluate((row) => row.scrollIntoView({ block: "center" }));
}

/** What the part has sent to change a setting. */
const sentChanges = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
    ).clawtrateFixture.sent.filter((each) => each.type === "changeGatewaySetting"),
  );

const SCENES: Array<{ name: string; query: string; ready: (page: Page) => Promise<void> }> = [
  { name: "settings-openclaw-all", query: ADMIN, ready: allSettings },
  {
    name: "settings-openclaw-all-search",
    query: ADMIN,
    ready: async (page) => {
      await allSettings(page);
      await page.getByRole("searchbox", { name: "Search OpenClaw's settings" }).fill("network");
      await expect(page.getByTestId("all-setting")).toHaveCount(2);
    },
  },
  { name: "settings-openclaw-all-choice", query: ADMIN, ready: choiceOpen },
  { name: "settings-openclaw-all-number", query: ADMIN, ready: numberChanged },
  { name: "settings-openclaw-all-number-range", query: ADMIN, ready: numberOutOfRange },
  { name: "settings-openclaw-all-pending", query: ADMIN, ready: twoWaiting },
  {
    name: "settings-openclaw-all-read",
    query: `scene=main&${OTTO_DISK}&access=read&version=2026.11.12`,
    ready: allSettings,
  },
];

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    for (const scene of SCENES) {
      test(`all settings: ${scene.name}`, async ({ page }) => {
        await openFixture(page, scene.query, "dark");
        await scene.ready(page);
        await settle(page);
        await expect(page).toHaveScreenshot(`${scene.name}-dark-${size.name}.png`);
      });
    }
  });
}

test.describe("All OpenClaw settings in the fixture", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-623: a choice and a number send one change each, the option chosen and the number typed, with what the row showed and its connection", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await twoWaiting(page);
    expect(await sentChanges(page)).toEqual([
      expect.objectContaining({
        path: "discovery.mdns.mode",
        value: "minimal",
        shown: { value: "off", set: true },
        stamp: expect.objectContaining({ hello: 1 }),
      }),
      expect.objectContaining({
        path: "media.maxSizeMb",
        value: 40,
        shown: { value: 25, set: true },
      }),
    ]);
    // Each waiting row says so.
    await expect(page.getByText("Waiting to be saved", { exact: true })).toHaveCount(2);
  });

  test("F-623: typing a number sends nothing; Escape or leaving the field puts the number back; Enter and Set each send the number typed", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await allSettings(page);
    const field = page.getByTestId("all-media-maxSizeMb-control");
    const set = page.getByTestId("all-media-maxSizeMb-set");
    await field.fill("40");
    await expect(set).toBeVisible();
    expect(await sentChanges(page)).toEqual([]);
    await field.press("Escape");
    await expect(field).toHaveValue("25");
    await expect(set).toHaveCount(0);
    await field.fill("41");
    await page.getByRole("searchbox", { name: "Search OpenClaw's settings" }).focus();
    await expect(field).toHaveValue("25");
    expect(await sentChanges(page)).toEqual([]);
    // Not a number: the line says so and nothing is sent.
    await field.fill("forty");
    await field.press("Enter");
    await expect(page.getByText("Use a number. Nothing was changed.")).toBeVisible();
    expect(await sentChanges(page)).toEqual([]);
    await field.fill("40");
    await field.press("Enter");
    await field.fill("60");
    await set.click();
    expect(await sentChanges(page)).toEqual([
      expect.objectContaining({ path: "media.maxSizeMb", value: 40 }),
      expect.objectContaining({ path: "media.maxSizeMb", value: 60 }),
    ]);
  });

  test("F-623: arrow keys through a choice's open options send nothing; Escape closes it; Enter chooses", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await allSettings(page);
    const button = page.getByTestId("all-discovery-mdns-mode-control");
    await button.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Show OpenClaw to nearby devices" });
    await expect(menu).toBeVisible();
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp", "End", "Home"])
      await page.keyboard.press(key);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await sentChanges(page)).toEqual([]);
    // A click outside closes it with nothing changed too.
    await button.click();
    await expect(menu).toBeVisible();
    await page.getByTestId("all-settings").click({ position: { x: 4, y: 4 } });
    await expect(menu).toHaveCount(0);
    expect(await sentChanges(page)).toEqual([]);
    // Enter on an option chooses it: one change, that option.
    await button.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: "minimal" })).toBeFocused();
    await page.keyboard.press("Enter");
    expect(await sentChanges(page)).toEqual([
      expect.objectContaining({ path: "discovery.mdns.mode", value: "minimal" }),
    ]);
  });

  test("a secret or a text shows only that it is set; a number shows its value; a choice under gateway offers nothing", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await allSettings(page);
    await expect(page.getByTestId("all-gateway-auth-token-value")).toHaveText("Set");
    await expect(page.locator("body")).not.toContainText("__OPENCLAW_REDACTED__");
    await expect(page.getByTestId("all-gateway-port-value")).toHaveText("18790");
    await expect(page.getByTestId("all-gateway-port-control")).toHaveCount(0);
    // A choice outside the closed subtrees shows its option on its button; one under `gateway`
    // shows its value and offers nothing, as every switch there does.
    await expect(page.getByTestId("all-discovery-mdns-mode-control")).toHaveText("off");
    await expect(page.getByTestId("all-gateway-bind-value")).toHaveText("loopback");
    await expect(page.getByTestId("all-gateway-bind-control")).toHaveCount(0);
    await expect(page.getByTestId("all-gateway-tls-enabled-control")).toHaveCount(0);
    await expect(page.getByTestId("all-gateway-projects-nativeGitHubSearch-control")).toHaveCount(
      0,
    );
    // A text is only set: its words are never on the page.
    await expect(page.getByTestId("all-messages-ackReaction-value")).toHaveText("Set");
    await expect(page.getByText("Changed in Models")).toBeVisible();
  });

  test("the gateway's settings are read only once their tab is chosen", async ({ page }) => {
    await openFixture(page, ADMIN);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "OpenClaw", exact: true }).click();
    await expect(settings.getByRole("tab", { name: "Models" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.waitForTimeout(500);
    const searches = () =>
      page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
          ).clawtrateFixture.sent.filter((each) => each.type === "searchGatewaySettings").length,
      );
    expect(await searches()).toBe(0);
    await settings.getByRole("tab", { name: "All OpenClaw settings" }).click();
    await expect.poll(searches).toBe(1);
  });

  test("a search that finds nothing says so in one line", async ({ page }) => {
    await openFixture(page, ADMIN);
    await allSettings(page);
    await page.getByRole("searchbox", { name: "Search OpenClaw's settings" }).fill("zzz");
    await expect(page.getByRole("status").filter({ hasText: "No setting matches" })).toHaveText(
      "No setting matches “zzz”.",
    );
  });
});
