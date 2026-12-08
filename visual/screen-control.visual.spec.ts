// A bot that can't control the gateway's screen (#1780, docs/parity.md F-690), in the fixture mode:
// a `computer` call refused with `COMPUTER_DRIVER_UNAVAILABLE` says so on its card with Get help;
// Help checks whether the gateway has something that can see and control a screen; and the
// Computer tab says the same with the steps OpenClaw documents. Dark first, at 1440 and phone
// width. Every name here is made up.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);
const SCENE = `scene=actions-no-desktop&${OTTO_DISK}`;
const LINE = "This gateway can't control its computer's screen yet";

/** The refused call's card, opened from its run's line: commands aren't shown by default. */
async function openCard(page: Page, theme: (typeof THEMES)[number]) {
  await openFixture(page, `${SCENE}&panel=closed`, theme);
  await page.getByTestId("run-line").locator("summary").first().click();
  const card = page.locator("[data-testid=tool-call][data-kind=computer]");
  await expect(card.locator(":scope > summary")).toContainText(LINE);
  await card.locator(":scope > summary").click();
  await expect(card.getByTestId("get-help")).toBeVisible();
  return card;
}

for (const theme of [...THEMES].reverse()) {
  for (const size of SHOWN) {
    test.describe(`${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("F-690: the refused computer call's card says so, with Get help", async ({ page }) => {
        await openCard(page, theme);
        await settle(page);
        await expect(page).toHaveScreenshot(`screen-control-card-${theme}-${size.name}.png`);
      });

      test("F-690: Get help checks whether the gateway can control a screen", async ({ page }) => {
        const card = await openCard(page, theme);
        await card.getByTestId("get-help").click();
        const panel = page.getByTestId("get-help-panel");
        await expect(panel.getByTestId("help-desktop")).toContainText(
          "Your gateway has nothing that can see and control a computer's screen.",
        );
        await expect(panel.getByTestId("help-account")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`screen-control-help-${theme}-${size.name}.png`);
      });

      test("F-690: the Computer tab says so, with Get help and the steps", async ({ page }) => {
        await openFixture(page, `${SCENE}&panel=open&tab=computer`, theme);
        const tab = page.getByTestId("computer-no-screen");
        await expect(tab).toContainText(`${LINE}.`);
        await expect(tab.getByRole("listitem")).toHaveCount(4);
        await expect(tab.getByTestId("get-help")).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`screen-control-tab-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-690: the Computer tab's Get help opens the same check", async ({ page }) => {
    await openFixture(page, `${SCENE}&panel=open&tab=computer`, "dark");
    await page.getByTestId("computer-no-screen").getByTestId("get-help").click();
    const panel = page.getByTestId("get-help-panel");
    await expect(panel.getByTestId("help-desktop")).toBeVisible();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((command) => command.type),
    );
    expect(sent.filter((type) => type.startsWith("help"))).toEqual(["helpCheck"]);
  });

  test("#1761: opened from a screen refusal while disconnected, the screen-control row stays hidden", async ({
    page,
  }) => {
    const card = await openCard(page, "dark");
    await page.evaluate(() => {
      (
        window as unknown as {
          clawtrateFixture: {
            setState: (change: (s: ClawtrateState) => ClawtrateState) => void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "reconnecting",
          error: { code: "UNAVAILABLE", message: "connect ECONNREFUSED", hint: null },
        },
      }));
    });
    await card.getByTestId("get-help").click();
    const panel = page.getByTestId("get-help-panel");
    await expect(panel.getByTestId("help-connection")).toContainText(
      "This device can't reach your gateway.",
    );
    await expect(panel.getByTestId("help-desktop")).toHaveCount(0);
  });
});
