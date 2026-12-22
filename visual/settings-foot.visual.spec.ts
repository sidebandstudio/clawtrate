// Settings › OpenClaw's foot (docs/design/gateway-settings.md sections 5 and 7): two changes that
// restart OpenClaw waiting for one Save and restart, in the words of the gateway's version; one of
// them changed on another device since, with both values; OpenClaw restarting to apply them; a
// value OpenClaw refused; and the two lines a save leaves when no read shows it running. Dark, at the widest desktop size and at phone width: light differs only
// in colour.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const ADMIN = `gateway=on&scene=main&${OTTO_DISK}&access=admin`;

/** Settings › Accounts › Default model, one of the two pages the foot waits under. */
async function openClaw(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await settings.getByRole("button", { name: /^Default model/ }).click();
  await expect(settings.getByRole("heading", { name: "Default model", level: 3 })).toBeVisible();
  await expect(page.getByTestId("settings-foot")).toBeVisible();
}

const SCENES = [
  { name: "settings-openclaw-pending", query: `${ADMIN}&settings=pending&version=2026.11.12` },
  {
    name: "settings-openclaw-pending-older",
    query: `${ADMIN}&settings=pending&version=2026.10.6`,
  },
  { name: "settings-openclaw-pending-since", query: `${ADMIN}&settings=since&version=2026.11.12` },
  {
    name: "settings-openclaw-restarting",
    query: `${ADMIN}&settings=restarting&version=2026.11.12`,
  },
  { name: "settings-openclaw-refused", query: `${ADMIN}&settings=refused&version=2026.11.12` },
  // Saved, but no read showed this write's revision running.
  {
    name: "settings-openclaw-unconfirmed",
    query: `${ADMIN}&settings=unconfirmed&version=2026.11.12`,
  },
  // Saved, then changed on another device.
  {
    name: "settings-openclaw-changed-since",
    query: `${ADMIN}&settings=changedsince&version=2026.11.12`,
  },
];

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    for (const scene of SCENES) {
      test(`foot: ${scene.name}`, async ({ page }) => {
        await openFixture(page, scene.query, "dark");
        await openClaw(page);
        await settle(page);
        await expect(page).toHaveScreenshot(`${scene.name}-dark-${size.name}.png`);
      });
    }
  });
}

test.describe("Settings › OpenClaw's foot in the fixture", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("a setting changed since is settled, then Save and restart sends one command and focus goes to its line", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&settings=since&version=2026.11.12`);
    await openClaw(page);
    const save = page.getByRole("button", { name: "Save and restart", exact: true });
    await expect(save).toBeDisabled();
    await page.getByRole("button", { name: "Use 18800", exact: true }).click();
    await expect(page.getByTestId("settings-since")).toHaveCount(0);
    await save.click();
    const line = page.getByRole("status").filter({ hasText: "Port is now 18800." });
    await expect(line).toBeFocused();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => String(each.type).includes("GatewaySetting")),
    );
    expect(sent.map((each) => each.type)).toEqual(["settleGatewaySetting", "saveGatewaySettings"]);
    // Each names what its screen showed: the conflict, and the connection.
    expect(sent[0]).toMatchObject({
      path: "gateway.port",
      keep: "mine",
      since: { value: 18810, set: true },
      value: 18800,
    });
    expect(sent[0]).toMatchObject({ stamp: { gatewayId: expect.any(String), hello: 1 } });
    expect(sent[1]).toMatchObject({ stamp: { gatewayId: expect.any(String), hello: 1 } });
  });

  test("Discard sets the changes aside, writes nothing, and focus goes to the page's heading", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&settings=pending`);
    await openClaw(page);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByTestId("settings-foot")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Default model", level: 3 })).toBeFocused();
    await expect(page.getByTestId("b-announcer")).toHaveText("Not changed");
  });

  test("Discard the host refuses while a Save runs says why, and announces nothing", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&settings=latched`);
    await openClaw(page);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByTestId("settings-foot").getByRole("status")).toHaveText(
      "A save is under way. Try again when it has ended.",
    );
    await expect(page.getByTestId("settings-foot")).toContainText("2 changes");
    // An announcement lands on the next frame: a few frames on, nothing has been said.
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100))),
        ),
    );
    await expect(page.getByTestId("b-announcer")).toHaveText("");
  });
});
