// Settings, Machines (docs/design/controls.md sections 15 and 19) against approved
// baselines. The main states at 1440, 1100, 800 and 390 px in light and dark; the rest
// at 1440 and 390 in light. The fixture's machines and devices are made up
// (apps/desktop/src/fixture/machines.ts).
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  THEMES,
  type Size,
} from "./fixture.ts";

type Scene = { name: string; rows: string; query: string; ready: (page: Page) => Promise<void> };

const PANE = `scene=main&${OTTO_DISK}&panel=open&tab=settings`;

async function machines(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Computer", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Computer", level: 3 })).toBeVisible();
}
const machinesReady = (page: Page) =>
  machines(page).then(() => expect(page.getByTestId("machine-rows")).toBeVisible());

/** From Computer's first level, a machine's page by its name, or the paired devices. */
async function machinePage(page: Page, to: string) {
  const settings = page.getByRole("dialog", { name: "Settings" });
  await (
    to === "devices"
      ? settings.getByTestId("paired-devices")
      : settings.locator(`[data-machine="${to}"] button`)
  ).click();
  await expect(settings.locator("#b-section-title")).toHaveText(
    to === "devices" ? "Paired devices" : to,
  );
  // The page has come to rest.
  await settings
    .locator(".b-view")
    .evaluate((view) => Promise.all(view.getAnimations().map((each) => each.finished)));
}

/** Shown at every size and in both themes. */
const MAIN: Scene[] = [
  { name: "machines", rows: "F-156 F-157", query: `${PANE}&access=admin`, ready: machinesReady },
  {
    name: "machines-read",
    rows: "F-156 F-157",
    query: `${PANE}&access=read`,
    ready: machinesReady,
  },
];

/** Shown at 1440 and 390, light. */
const MORE: Scene[] = [
  {
    name: "machines-override",
    rows: "F-156",
    query: `${PANE}&access=admin&override=1&machine=shared`,
    ready: async (page) => {
      await machinesReady(page);
      await machinePage(page, "media-box");
    },
  },
  {
    name: "machines-devices",
    rows: "F-157",
    query: `${PANE}&access=admin`,
    ready: async (page) => {
      await machinesReady(page);
      await machinePage(page, "devices");
      await expect(page.getByTestId("device-list")).toBeVisible();
    },
  },
  {
    name: "machines-offline",
    rows: "F-156 F-157",
    query: `${PANE}&access=admin&machine=offline`,
    ready: machinesReady,
  },
  {
    name: "machines-none",
    rows: "F-157",
    query: `${PANE}&access=admin&machine=none`,
    ready: async (page) => {
      await machinesReady(page);
      // Why there is only the gateway's machine, behind the "i".
      await page.getByRole("button", { name: "About Machines" }).click();
      await expect(page.getByTestId("machines-none")).toBeVisible();
    },
  },
  {
    name: "machines-remove",
    rows: "F-157",
    query: `${PANE}&access=admin`,
    ready: async (page) => {
      await machinesReady(page);
      await machinePage(page, "studio-mac");
      await page.getByRole("button", { name: "Remove studio-mac…" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
  {
    name: "machines-loading",
    rows: "F-157",
    query: `${PANE}&access=admin&machine=loading`,
    ready: async (page) => {
      await machines(page);
      await expect(page.getByTestId("machines-loading")).toBeVisible();
    },
  },
];

function shoot(scene: Scene, size: Size, theme: (typeof THEMES)[number]) {
  test(`${scene.rows}: machines: ${scene.name}`, async ({ page }) => {
    await openFixture(page, scene.query, theme);
    await scene.ready(page);
    await picture(page, `machines-${scene.name}-${theme}-${size.name}.png`);
  });
}

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of MAIN) shoot(scene, size, theme);
      if (theme === "light" && (size.name === "1440" || size.phone))
        for (const scene of MORE) shoot(scene, size, theme);
    });
  }
}
