// Desktop notifications in the fixture mode (docs/design/notifications.md): a bot's Notifications
// switch in its settings, its state when the system has notifications off, and what choosing a
// notification opens. The fixture's host is a stand-in: no system notification is shown, and one
// can't be pictured here.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PANE = `scene=main&${OTTO_DISK}&panel=open&tab=settings`;
const HEAT_PUMP = "agent:clawtrate-main-bot:heat-pump";

type Stand = {
  shownBot: string | null;
  choose(target: {
    gatewayId: string;
    botId: string;
    taskKey: string;
    sessionId: string;
    card: null;
  }): void;
};
const stand = (page: Page) =>
  page.evaluate(() => {
    const host = (window as unknown as { clawtrateNotifications?: Stand }).clawtrateNotifications;
    return host ? { shownBot: host.shownBot } : null;
  });

/** A task's session id, as the fixture's state has it. */
const sessionOf = (page: Page, botId: string, key: string) =>
  page.evaluate(
    ([bot, taskKey]) =>
      (
        window as unknown as {
          clawtrateFixture: {
            getState(): {
              tasksByBot: Record<string, { key: string; sessionId: string | null }[]>;
            };
          };
        }
      ).clawtrateFixture
        .getState()
        .tasksByBot[bot!]!.find((each) => each.key === taskKey)!.sessionId!,
    [botId, key],
  );

/** The fixture gateway's identity, as its state has it. */
const gatewayOf = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          clawtrateFixture: { getState(): { connection: { gatewayId: string | null } } };
        }
      ).clawtrateFixture.getState().connection.gatewayId,
  );

test.describe("a bot's Notifications switch", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-202: on for every bot, kept on this device, and turned off and on by keyboard", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=on`);
    const tab = page.getByTestId("bot-settings");
    await expect(tab.getByRole("heading", { name: "Notifications", level: 3 })).toBeVisible();
    const toggle = tab.getByRole("switch", { name: "Notifications" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(toggle).toHaveAccessibleDescription("Kept on this device.");
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  test("F-202: a bot switched off shows off; the web preview has no row at all", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=bot-off`);
    await expect(page.getByRole("switch", { name: "Notifications" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await openFixture(page, PANE);
    await expect(page.getByTestId("bot-settings")).toBeVisible();
    await expect(page.getByTestId("bot-notifications")).toHaveCount(0);
  });

  test("F-204: with the system's notifications off, a mark and where to turn them on", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    const toggle = page.getByRole("switch", { name: "Notifications" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("system-notify-off")).toBeVisible();
    await expect(toggle).toHaveAccessibleDescription(
      "Your system has notifications off for Clawtrate. Turn them on in System Settings › Notifications › Clawtrate. Kept on this device.",
    );
  });
});

test.describe("what the host is told and what a notification opens", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-204: the host is told which bot is on screen", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("otto");
  });

  test("F-207: choosing a notification opens that very task, only on the gateway it came from", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    await expect(page.locator(".title-pill").first()).toContainText("Otto");
    const choose = (gatewayId: string, sessionId: string) =>
      page.evaluate(
        ([gateway, taskKey, session]) =>
          (window as unknown as { clawtrateNotifications: Stand }).clawtrateNotifications.choose({
            gatewayId: gateway!,
            botId: "clawtrate-main-bot",
            taskKey: taskKey!,
            sessionId: session!,
            card: null,
          }),
        [gatewayId, HEAT_PUMP, sessionId],
      );
    const session = await sessionOf(page, "clawtrate-main-bot", HEAT_PUMP);
    // Another gateway, or the key now another conversation's: nothing opens.
    await choose("f".repeat(64), session);
    const gateway = (await gatewayOf(page))!;
    await choose(gateway, `${session}-other`);
    await expect(page.locator(".title-pill").first()).toContainText("Otto");
    await choose(gateway, session);
    await expect(page.locator(".title-pill").first()).toContainText("Heat pump vs. gas furnace");
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("clawtrate-main-bot");
  });
});

test.describe("1440 dark", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-202: the Notifications switch in a bot's settings", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=on`);
    const row = page.getByTestId("bot-notifications");
    await row.scrollIntoViewIfNeeded();
    await settle(page);
    await expect(page).toHaveScreenshot("notifications-on-dark-1440.png");
  });

  test("F-204: the switch while the system has notifications off, its i open", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    const row = page.getByTestId("bot-notifications");
    await row.scrollIntoViewIfNeeded();
    await row.getByRole("button", { name: "About Notifications" }).focus();
    await expect(page.locator("#bot-notify-note")).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot("notifications-system-off-dark-1440.png");
  });
});
