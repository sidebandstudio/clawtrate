// Settings › Updates on the engine: Clawtrate on this device, then Your computers with the
// computer where the bots live, its engine's version and where its update stands, at 1440 (dark
// and light) and at phone width. Devbox's engine is 0.0.9, the app 0.1.0
// (apps/desktop/src/fixture/engine-update.ts).
import { test, type Page } from "@playwright/test";
import type { BotHome, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

// As tall as the page needs, so the whole of it shows.
const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1300 };
const PHONE = SIZES.find((size) => size.name === "phone")!;
const at = (scene: string, updates = "nothing-newer&signed=1") =>
  `scene=main&engine=on&panel=closed&${OTTO_DISK}&platform=darwin&updates=${updates}&engineupdate=${scene}`;

async function openUpdates(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Updates", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Updates");
  return settings.locator(".settings-updates");
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`settings page updates ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4658: Updates shows this device's Clawtrate, then the computer's engine and its state", async ({
      page,
    }) => {
      // A build that installs its own updates, and an engine its check found on the newest release.
      await openFixture(page, at("current"), theme);
      const updates = await openUpdates(page);
      await expect(updates.locator("h4")).toHaveText([
        "Clawtrate on this device",
        "Your computers",
      ]);
      const card = updates.locator(".updates-card");
      await expect(card.locator(".update-app-mark")).toBeVisible();
      await expect(card.getByTestId("update-version")).toHaveText("Version 0.1.0");
      await expect(card.getByRole("button", { name: "Check for updates" })).toBeVisible();
      // The track: a choice of two, the arrow keys move it.
      const track = card.getByRole("radiogroup", { name: "Update track" });
      await expect(track.getByRole("radio")).toHaveCount(2);
      await expect(card.locator(".update-track .sp-line")).toHaveText(
        "Use this track for the next check.",
      );
      await expect(
        card.getByRole("switch", { name: "Download updates in the background" }),
      ).toBeVisible();
      await expect(card.getByTestId("build-details").locator("summary")).toHaveText(
        "Build detailsMac · Stable",
      );
      const computer = updates.getByTestId("updates-computer");
      await expect(computer).toContainText("Devbox");
      await expect(computer.locator(".sp-line")).toHaveText("Engine 0.0.9");
      await expect(updates.getByTestId("updates-computer-state")).toHaveText(
        "No newer version yet",
      );
      // Nothing to update: the computer's row alone, no card under it.
      await expect(updates.getByRole("group", { name: "Clawtrate update" })).toHaveCount(0);
      await picture(page, `settings-page-updates-${theme}-${size.name}.png`);
    });
  });
}

test.describe("settings page updates unsigned", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: a build that can't install updates says so under its card", async ({ page }) => {
    await openFixture(page, at("current", "nothing-newer"), "dark");
    const updates = await openUpdates(page);
    const note = updates.getByText("This build can't install updates itself.", { exact: true });
    await expect(note).toBeVisible();
    const card = updates.locator(".updates-card");
    const below = (await note.boundingBox())!.y;
    const { y, height } = (await card.boundingBox())!;
    expect(below).toBeGreaterThan(y + height);
    await picture(page, "settings-page-updates-unsigned-dark-1440.png");
  });
});

test.describe("settings page updates states", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: the computer's row says each step of the engine's update in words", async ({
    page,
  }) => {
    for (const [scene, words] of [
      ["waiting", "Waiting for bots"],
      ["updating", "Updating"],
      ["installed", "Ready at next restart"],
      ["rolled-back", "Couldn't update"],
      ["no-feed", "Couldn't update"],
      // A check that failed is no failed update: the card says why.
      ["check-no-feed", "Older than this app"],
    ] as const) {
      await openFixture(page, at(scene), "dark");
      const updates = await openUpdates(page);
      await expect(updates.getByTestId("updates-computer-state")).toHaveText(words);
      // Something to do or wait for: today's card under the row.
      await expect(updates.getByRole("group", { name: "Clawtrate update" })).toBeVisible();
    }
  });

  test("#4658: an update that waits for bots says so on the title bar's button and the row, and Update now ends the wait", async ({
    page,
  }) => {
    await openFixture(page, at("finishing"), "dark");
    await expect(page.locator(".update-button:visible")).toHaveAccessibleName(
      "Devbox update waiting",
    );
    const updates = await openUpdates(page);
    const state = updates.getByTestId("updates-computer-state");
    await expect(state).toHaveText("Waiting for bots");
    await picture(page, "settings-page-updates-finishing-dark-1440.png");
    await updates.getByRole("button", { name: "Update now", exact: true }).click();
    await expect(state).toHaveText("Restarting");
  });

  test("#4658: a gateway has no Your computers", async ({ page }) => {
    await openFixture(page, `scene=main&gateway=on&${OTTO_DISK}&panel=closed`, "dark");
    const updates = await openUpdates(page);
    await expect(updates.getByText("Your computers")).toHaveCount(0);
    await expect(updates.getByTestId("updates-computer")).toHaveCount(0);
  });
});

/** Devbox, where the bots live, with this Mac and four more computers beside it, as the host says. */
async function withComputers(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const home = (id: string, change: Partial<BotHome>): BotHome => ({
      id,
      name: id,
      kind: "code",
      current: false,
      connected: true,
      gatewayId: `${id}-engine`,
      bots: [],
      tasksByBot: {},
      ...change,
    });
    clawtrateFixture.setState((state) => ({
      ...state,
      botHomeId: "Devbox",
      botHomes: [
        home("this Mac", { kind: "here", engineVersion: "0.1.0" }),
        home("Devbox", {
          current: true,
          gatewayId: state.connection.gatewayId,
          bots: state.bots,
          tasksByBot: state.tasksByBot,
        }),
        home("homelab", { kind: "ssh", engineVersion: "0.0.9" }),
        // Older too, and its own check found nothing newer.
        home("studio", {
          engineVersion: "0.0.9",
          engineUpdate: { phase: "current", current: "0.0.9" },
        }),
        home("workshop", {
          kind: "ssh",
          engineVersion: "0.0.8",
          engineUpdate: { phase: "updating", waitsForBots: true },
        }),
        home("attic", { connected: false }),
      ],
      connection: {
        ...state.connection,
        otherComputer: { name: "Devbox", host: "devbox.example", current: true, here: "this Mac" },
      },
    }));
  });
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`settings page updates computers ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4658: Your computers lists each computer with its engine's version, and a row opens that computer's page", async ({
      page,
    }) => {
      await openFixture(page, at("current"), theme);
      const updates = await openUpdates(page);
      await withComputers(page);
      const others = updates.getByTestId("updates-other-computer");
      await expect(others.locator(".sp-title")).toHaveText([
        "This Mac",
        "homelab",
        "studio",
        "workshop",
        "attic",
      ]);
      await expect(others.locator(".sp-line")).toHaveText([
        "Engine 0.1.0",
        "Engine 0.0.9",
        "Engine 0.0.9",
        "Engine 0.0.8",
      ]);
      await expect(updates.getByTestId("updates-other-computer-state")).toHaveText([
        "Older than this app",
        "No newer version yet",
        "Waiting for bots",
        "Offline",
      ]);
      await picture(page, `settings-page-updates-computers-${theme}-${size.name}.png`);

      const title = settingsPage(page).locator("#b-section-title");
      await others.nth(1).click();
      await expect(title).toContainText("homelab");
      await expect(title).toBeFocused();
      // Back leads to the list of computers.
      await page.getByRole("button", { name: "Back to Computers" }).click();
      await expect(title).toHaveText("Computers");
    });
  });
}

test("#8164: with chat updates off the existing single computer update still opens in Settings", async ({
  page,
}) => {
  await openFixture(page, at("ready"), "dark");
  await expect(page.getByRole("button", { name: "Update all", exact: true })).toHaveCount(0);
  const updates = await openUpdates(page);
  await expect(updates.getByRole("button", { name: "Check for updates" })).toBeVisible();
  await expect(updates.getByRole("button", { name: "Review updates", exact: true })).toHaveCount(0);
  await updates.getByRole("button", { name: "Update Clawtrate on Devbox" }).click();
  await expect(updates.getByTestId("updates-computer-state")).toHaveText("Updating");
});
