import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

async function pending(page: Page, removals: ClawtrateState["pendingRemovals"]) {
  await page.evaluate((pendingRemovals) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    // With only this Mac listed, the host sends its id without a separate list of homes.
    clawtrateFixture.setState(({ pendingRemovals: _, ...state }) => ({
      ...state,
      botHomeId: "home-here",
      ...(pendingRemovals && { pendingRemovals }),
    }));
  }, removals);
}

async function fits(notice: Locator, text: string) {
  await expect(notice).toHaveText(text);
  await expect(notice).toBeVisible();
  expect(
    await notice.evaluate((line) => {
      const box = line.getBoundingClientRect();
      return (
        box.left >= 0 && box.right <= window.innerWidth && line.scrollWidth <= line.clientWidth
      );
    }),
  ).toBe(true);
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`Pending removals ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      test("#6058: Computers shows an unlisted removal on the list and this Mac's on its own page until confirmed", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`, theme);
        await page.keyboard.press("ControlOrMeta+,");
        const settings = settingsPage(page);
        await settings.getByRole("button", { name: "Computers", exact: true }).click();
        const list = settings.getByTestId("machines");
        await expect(list).toBeVisible();
        const first =
          "This device wasn't removed yet. Clawtrate tries again when it next connects to";
        const notice = settings.getByRole("status").filter({ hasText: first });
        const here = { homeId: "home-here" };
        const buttons = settings.getByRole("button");
        const before = await buttons.count();
        await pending(page, [here, { computer: "Studio" }]);
        await fits(
          notice,
          `${first} Studio. You can also remove it on Studio, in its list of devices.`,
        );
        await expect(buttons).toHaveCount(before);
        await picture(page, `pending-removals-list-${theme}-${size.name}.png`);

        await pending(page, [here]);
        await expect(notice).toHaveCount(0);
        await list.locator('[data-machine="here"] .mh-open').click();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
        await fits(notice, `${first} this Mac.`);
        await picture(page, `pending-removals-here-${theme}-${size.name}.png`);
        const withNotice = await buttons.count();
        await pending(page, undefined);
        await expect(notice).toHaveCount(0);
        await expect(buttons).toHaveCount(withNotice);
      });
    });
  }
}
