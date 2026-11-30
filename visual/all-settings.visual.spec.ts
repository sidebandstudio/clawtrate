// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5), in the
// fixture: every setting grouped, a search, two changes that restart OpenClaw waiting in the foot,
// and the part read-only without admin. Dark, at the widest desktop size and at phone width: light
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

/** Two changes that restart OpenClaw, made with the part's own controls. */
async function twoWaiting(page: Page) {
  await allSettings(page);
  await page.getByTestId("all-discovery-mdns-mode-control").selectOption("minimal");
  await page.getByTestId("all-diagnostics-enabled-control").click();
  await expect(page.getByTestId("settings-foot")).toContainText("2 changes");
}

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

  test("a switch and a choice send one change each, with what the row showed and its connection", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await twoWaiting(page);
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => each.type === "changeGatewaySetting"),
    );
    expect(sent).toEqual([
      expect.objectContaining({
        path: "discovery.mdns.mode",
        value: "minimal",
        shown: { value: "off", set: true },
        stamp: expect.objectContaining({ hello: 1 }),
      }),
      expect.objectContaining({
        path: "diagnostics.enabled",
        value: true,
        shown: { value: false, set: true },
      }),
    ]);
    // Each waiting row says so.
    await expect(page.getByText("Waiting to be saved", { exact: true })).toHaveCount(2);
  });

  test("a secret shows only that it is set; every other kind shows its value and offers nothing", async ({
    page,
  }) => {
    await openFixture(page, ADMIN);
    await allSettings(page);
    await expect(page.getByTestId("all-gateway-auth-token-value")).toHaveText("Set");
    await expect(page.locator("body")).not.toContainText("__OPENCLAW_REDACTED__");
    await expect(page.getByTestId("all-gateway-port-value")).toHaveText("18790");
    await expect(page.getByTestId("all-gateway-port-control")).toHaveCount(0);
    // A switch and a choice that decide who can reach OpenClaw show their value and offer nothing.
    await expect(page.getByTestId("all-gateway-bind-value")).toHaveText("loopback");
    await expect(page.getByTestId("all-gateway-bind-control")).toHaveCount(0);
    await expect(page.getByTestId("all-gateway-tls-enabled-control")).toHaveCount(0);
    // So does any other switch under `gateway`.
    await expect(page.getByTestId("all-gateway-projects-nativeGitHubSearch-control")).toHaveCount(
      0,
    );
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
