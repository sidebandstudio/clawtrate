import { test, type Page } from "@playwright/test";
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

/** The host says no keyring keeps the computers added (Linux), or stops saying it. */
async function noKeyring(page: Page, on: boolean) {
  await page.evaluate((on) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState(({ noKeyring: _, ...state }) => ({
      ...state,
      ...(on && { noKeyring: true as const }),
    }));
  }, on);
}

const LINE =
  "This computer's keyring isn't available, so the computers you add are kept only until Clawtrate quits.";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`No keyring ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      test("#6985: Computers says the computers added are kept only until Clawtrate quits while no keyring keeps them", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`, theme);
        await page.keyboard.press("ControlOrMeta+,");
        const settings = settingsPage(page);
        await settings.getByRole("button", { name: "Computers", exact: true }).click();
        await expect(settings.getByTestId("machines")).toBeVisible();
        const line = settings.getByRole("status").filter({ hasText: "keyring" });
        await expect(line).toHaveCount(0);
        const buttons = settings.getByRole("button");
        const before = await buttons.count();

        await noKeyring(page, true);
        await expect(line).toHaveText(LINE);
        await expect(line).toBeVisible();
        // On the page, whole: nothing cut at either side, and no button added.
        expect(
          await line.evaluate((note) => {
            const box = note.getBoundingClientRect();
            return (
              box.left >= 0 &&
              box.right <= window.innerWidth &&
              note.scrollWidth <= note.clientWidth
            );
          }),
        ).toBe(true);
        await expect(buttons).toHaveCount(before);
        await picture(page, `no-keyring-${theme}-${size.name}.png`);

        await noKeyring(page, false);
        await expect(line).toHaveCount(0);
      });
    });
  }
}
