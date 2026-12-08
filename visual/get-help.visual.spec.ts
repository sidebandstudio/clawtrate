// Get help with no model (#1649, docs/parity.md F-653), in the fixture mode: the panel the gateway
// menu opens over a dead connection, over a restart the gateway announced, and with everything
// answering. Each check is one line; its reason is behind its "i". Dark first, at 1440 and phone
// width. Every name and address here is made up.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, showList, SIZES, THEMES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

const STATES = [
  { name: "down", scene: "scene=offline-down", first: "This device can't reach your gateway." },
  { name: "restarting", scene: "scene=restarting", first: "This device can't reach your gateway." },
  { name: "answering", scene: "scene=main", first: "Your gateway answered." },
] as const;

/** The gateway menu's Get help, from the rail's gateway row. */
async function openHelp(page: Page) {
  await showList(page);
  await page
    .getByRole("button", { name: /Open the gateway menu\.$/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Get help…" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByRole("heading", { name: "Get help" })).toBeVisible();
  await expect(panel.getByTestId("help-checks")).toBeVisible();
  return panel;
}

for (const theme of [...THEMES].reverse()) {
  for (const size of SHOWN) {
    test.describe(`${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      for (const state of STATES) {
        test(`F-653: Get help with the gateway ${state.name}`, async ({ page }) => {
          await openFixture(page, state.scene, theme);
          const panel = await openHelp(page);
          await expect(panel.getByTestId("help-connection")).toContainText(state.first);
          if (state.name === "restarting")
            await expect(panel.getByTestId("help-restart")).toContainText(
              "OpenClaw is restarting.",
            );
          await expect(panel.getByTestId("help-repair")).toHaveCount(
            state.name === "answering" ? 0 : 1,
          );
          await settle(page);
          await expect(page).toHaveScreenshot(`get-help-${state.name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-653: the reason is behind the information button, and the repair sends only the reconnect", async ({
    page,
  }) => {
    await openFixture(page, "scene=offline-down", "dark");
    const panel = await openHelp(page);
    const row = panel.getByTestId("help-connection");
    await expect(row.getByRole("note")).toBeHidden();
    await row.getByRole("button", { name: /^About / }).click();
    await expect(row.getByRole("note")).toContainText(
      "The last attempt to connect got no greeting.",
    );
    await panel.getByTestId("help-repair").click();
    await expect(panel.getByTestId("help-status")).toHaveText(
      "Clawtrate couldn't reach your gateway again.",
    );
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((command) => command.type),
    );
    expect(sent.filter((type) => type.startsWith("help"))).toEqual(["helpCheck", "helpRepair"]);
  });

  test("#1761: Reconnect and check again hides once the device points at another gateway", async ({
    page,
  }) => {
    await openFixture(page, "scene=offline-down", "dark");
    const panel = await openHelp(page);
    await expect(panel.getByTestId("help-repair")).toBeVisible();
    await page.evaluate(() => {
      (
        window as unknown as {
          clawtrateFixture: {
            setState: (change: (s: ClawtrateState) => ClawtrateState) => void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      }));
    });
    await panel.getByTestId("help-check").click();
    await expect(panel.getByTestId("help-gateway")).toContainText(
      "A different gateway answered here.",
    );
    await expect(panel.getByTestId("help-repair")).toHaveCount(0);
  });
});
