// The search palette on the engine against approved baselines, dark, at 1440 and at phone width:
// with nothing found, with message results, and offline. The engine can't search routines yet, so
// the palette asks nothing of them and draws nothing of them (#2523); the fixture refuses a routine
// search on the engine as the engine client does. The connection is made the engine's as its client
// folds it (packages/engine-client/src/fold/connection.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

async function onEngine(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
    }));
  });
}

const sent = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((each) => each.type === type),
    type,
  );

const SCENES = [
  { name: "none", scene: "main", text: "kayak", status: ["No results for “kayak”."] },
  { name: "messages", scene: "main", text: "router", status: null },
  {
    name: "offline",
    scene: "offline",
    text: "kayak",
    status: [
      "No results for “kayak”.",
      "Messages and files weren't searched. Clawtrate isn't connected to this Mac.",
    ],
  },
];

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's search palette at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const scene of SCENES) {
      test(`F-033: the palette on the engine, ${scene.name}`, async ({ page }) => {
        await openFixture(page, `scene=${scene.scene}&${OTTO_DISK}&search=on&routines=on`);
        await onEngine(page);
        await page.keyboard.press("ControlOrMeta+K");
        const palette = page.getByTestId("search-palette");
        const field = palette.getByRole("combobox", { name: "Search" });
        await expect(field).toBeFocused();
        await expect(field).toHaveAttribute(
          "placeholder",
          "Search bots, tasks, messages, files, links and settings",
        );
        await page.keyboard.type(scene.text);
        // Once nothing in view is pending, the live region speaks.
        await expect(palette.getByTestId("search-announcer")).not.toHaveText("");
        await expect(palette.getByTestId("search-group-routines")).toHaveCount(0);
        await expect(palette).not.toContainText(/routines?/i);
        await expect(palette.getByTestId("search-announcer")).not.toContainText(/routines?/i);
        if (scene.status === null) {
          await expect(
            palette.getByTestId("search-group-messages").getByRole("option").first(),
          ).toBeVisible();
          await expect(palette.getByTestId("search-status")).toHaveCount(0);
        } else
          await expect(palette.getByTestId("search-status").locator("p")).toHaveText(scene.status);
        expect(await sent(page, "searchRoutines")).toEqual([]);
        await settle(page);
        await expect(page).toHaveScreenshot(`search-engine-${scene.name}-dark-${size.name}.png`);
      });
    }
  });
}
