// The Work pane's Computer tab (work-pane.md, Part 3) against approved
// baselines, in light and dark at 1440, 1100 and 800 px and at phone width:
// every state of sections 17 to 19, the full view and its control bar, and
// the machine. The fixture answers with the engine itself and a scripted
// computer plugin (apps/desktop/src/fixture/computer.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";
import {
  COMPUTER,
  computerPanel,
  control,
  controlBar,
  fullView,
  openFull,
  OTTO_COMPUTER,
  painted,
  refusals,
  take,
  tileReady,
  watch,
} from "./computer-helpers.ts";

type Scene = { name: string; rows: string; query: string; ready: (page: Page) => Promise<void> };
const panel = computerPanel;

const SCENES: Scene[] = [
  {
    name: "computer-browserfailed",
    rows: "F-141",
    query: `${COMPUTER}&computer=nopluginfailed`,
    ready: async (page) => {
      await expect(panel(page).getByTestId("computer-browser-failed")).toBeVisible();
      // The gateway's reason, open behind its "i".
      await panel(page).getByRole("button", { name: "About the gateway's reason" }).click();
      await expect(panel(page).locator("#computer-browser-why")).toBeVisible();
    },
  },
  {
    name: "computer-unconfigured",
    rows: "F-141",
    query: `${COMPUTER}&computer=unconfigured`,
    ready: (page) =>
      expect(
        panel(page).getByText("Watching isn't set up for Juniper on this gateway."),
      ).toBeVisible(),
  },
  {
    name: "computer-unused",
    rows: "F-141",
    query: `${COMPUTER}&computer=unused`,
    ready: (page) => expect(panel(page).getByText("No screen to show")).toBeVisible(),
  },
  {
    name: "computer-readonly",
    rows: "F-141",
    query: `${COMPUTER}&computer=watching&access=read`,
    ready: (page) =>
      expect(
        panel(page).getByText(
          "Watching needs a connection that can send. This device is read-only.",
        ),
      ).toBeVisible(),
  },
  {
    name: "computer-closed",
    rows: "F-141",
    query: `${COMPUTER}&computer=closed`,
    ready: (page) =>
      expect(
        panel(page).getByText("Juniper's browser has no tabs open.", { exact: false }),
      ).toBeVisible(),
  },
  {
    // The view can't be shown: one line and Try again (#1453).
    name: "computer-viewfail",
    rows: "F-140",
    query: `${COMPUTER}&computer=viewfail`,
    ready: (page) =>
      expect(
        panel(page).locator(".screen[data-state=ended]").getByRole("button", { name: "Try again" }),
      ).toBeVisible(),
  },
  {
    name: "computer-watching",
    rows: "F-142",
    query: `${COMPUTER}&computer=watching`,
    ready: watch,
  },
  {
    name: "computer-active",
    rows: "F-139",
    query: `${COMPUTER}&computer=active`,
    ready: async (page) => {
      await tileReady(page);
      await expect(page.getByTestId("computer-button")).toHaveAttribute("data-active", "true");
    },
  },
  { name: "computer-full", rows: "F-142", query: `${COMPUTER}&computer=watching`, ready: openFull },
  {
    name: "computer-draining",
    rows: "F-142",
    query: `${COMPUTER}&computer=draining`,
    ready: async (page) => {
      await openFull(page);
      await take(page);
      await expect(controlBar(page)).toContainText("Waiting for the gateway to confirm control…");
    },
  },
  {
    name: "computer-control",
    rows: "F-142 F-145",
    query: `${COMPUTER}&computer=control`,
    ready: control,
  },
  {
    name: "computer-control-tile",
    rows: "F-142",
    query: `${COMPUTER}&computer=control`,
    ready: async (page) => {
      await control(page);
      await fullView(page)
        .getByRole("button", { name: /^Close the full view/ })
        .click();
      await expect(panel(page).getByTestId("computer-tile-control")).toBeVisible();
    },
  },
  {
    name: "computer-busy",
    rows: "F-142",
    query: `${COMPUTER}&computer=busy`,
    ready: async (page) => {
      await openFull(page);
      await take(page);
      await expect(controlBar(page)).toContainText(
        "Juniper is still acting in this browser. Try again in a moment.",
      );
    },
  },
  {
    name: "computer-unsettled",
    rows: "F-142",
    query: `${COMPUTER}&computer=unsettled`,
    ready: async (page) => {
      await openFull(page);
      await take(page);
      await expect(controlBar(page)).toContainText("A page in Juniper's browser is still loading.");
    },
  },
  {
    name: "computer-conflict",
    rows: "F-142",
    query: `${COMPUTER}&computer=conflict`,
    ready: async (page) => {
      await openFull(page);
      await take(page);
      await expect(controlBar(page)).toContainText(
        "Someone on another device is asking for control of Juniper's browser.",
      );
    },
  },
  {
    name: "computer-elsewhere",
    rows: "F-142",
    query: `${COMPUTER}&computer=elsewhere`,
    ready: async (page) => {
      await tileReady(page);
      await expect(panel(page).getByTestId("computer-elsewhere")).toBeVisible();
    },
  },
  {
    name: "computer-stuck",
    rows: "F-149",
    query: `${COMPUTER}&computer=stuck`,
    ready: async (page) => {
      await openFull(page);
      await take(page);
      for (let i = 0; i < 2; i++) {
        await refusals(page, i + 1);
        await expect(controlBar(page)).toContainText("Juniper is still acting");
        await controlBar(page).getByRole("button", { name: "Try again" }).click();
      }
      await refusals(page, 3);
      await expect(controlBar(page)).toContainText("Juniper is still acting");
      await fullView(page)
        .getByRole("button", { name: /^Close the full view/ })
        .click();
      await expect(panel(page).getByTestId("computer-stuck")).toBeVisible();
    },
  },
  {
    name: "computer-ended",
    rows: "F-142",
    query: `${COMPUTER}&computer=ended`,
    ready: async (page) => {
      await expect(panel(page).getByText("The view ended.", { exact: true })).toBeVisible();
    },
  },
  {
    name: "computer-tabclosed",
    rows: "F-142",
    query: `${COMPUTER}&computer=tabclosed`,
    ready: async (page) => {
      await expect(panel(page).getByText("This tab was closed.")).toBeVisible();
    },
  },
  {
    name: "computer-releasefail",
    rows: "F-145",
    query: `${COMPUTER}&computer=releasefail`,
    ready: async (page) => {
      await control(page);
      await controlBar(page).getByRole("button", { name: "Give back control" }).click();
      await expect(controlBar(page)).toContainText("Giving control back wasn't confirmed.");
    },
  },
  {
    name: "computer-complexquestion",
    rows: "F-145",
    query: `${COMPUTER}&computer=complexquestion`,
    ready: async (page) => {
      await control(page);
      await expect(
        controlBar(page).getByRole("button", { name: "Give back control and answer" }),
      ).toBeVisible();
    },
  },
  {
    // The gateway's desktop, on the page where Otto's machine is set (moved there, #1440).
    name: "runs-on-desktop-preparefail",
    rows: "F-150",
    query: `${OTTO_COMPUTER.replace("tab=computer", "tab=settings")}&computer=desktopfail`,
    ready: async (page) => {
      await page.getByRole("button", { name: /^Where Otto runs: / }).click();
      const runs = page.getByTestId("runs-on-page");
      await runs.getByRole("button", { name: "Prepare it again" }).click();
      await expect(runs.getByTestId("desktop-prepare-failed")).toBeVisible();
      // The prepare's own reason, open behind its "i".
      await runs.getByRole("button", { name: "About the gateway's reason" }).click();
      await expect(runs.locator("#desktop-prepare-failed-why")).toBeVisible();
    },
  },
];

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES) {
        test(`${scene.rows}: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await scene.ready(page);
          await settle(page);
          await expect(page).toHaveScreenshot(`${scene.name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

// The gateway's own browser route, without the plugin (#28): watching the task's tab with admin
// already held, and the one sentence without it. Dark, at desktop and phone width.
for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`native ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    test("F-140: the task's tab watched on the gateway's own route, watching only", async ({
      page,
    }) => {
      await openFixture(page, `${COMPUTER}&computer=native`, "dark");
      await tileReady(page);
      await expect(panel(page).getByTestId("computer-caption")).toContainText(
        "The gateway's browser, shared by its bots: watching only",
      );
      await expect(page.getByRole("button", { name: "Take control" })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`computer-native-dark-${size.name}.png`);
    });
    test("F-141: without admin, one sentence and nothing to press", async ({ page }) => {
      await openFixture(page, `${COMPUTER}&computer=nativeneedsadmin`, "dark");
      await expect(panel(page).getByTestId("computer-needs-admin")).toHaveText(
        "Watching Juniper's browser needs full control on this gateway, which this device doesn't have.",
      );
      await expect(panel(page).getByTestId("computer-needs-admin").getByRole("button")).toHaveCount(
        0,
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`computer-native-needs-admin-dark-${size.name}.png`);
    });
  });
}

// The gateway's own computer: its row in each state, and its picture grown to the window, with
// Watching and Take control. Dark, at desktop and phone width; the picture is the scripted
// desktop's (tools/dev-gateway/src/scripted-desktop.ts), still.
const DESKTOP = `${COMPUTER}&computer=nopluginempty`;
const DESKTOP_WORDS = [
  ["off", "Not set up"],
  ["signin", "Needs its login"],
  ["password", "Needs its login"],
  ["live", "Awake"],
  ["working", "Working"],
  ["unreachable", "Can't reach it"],
  ["needsadmin", "Needs full control"],
  ["same", "Awake"],
] as const;
const desktopRow = (page: Page) => panel(page).getByTestId("desktop-row");
for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`desktop ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    for (const [state, word] of DESKTOP_WORDS)
      test(`F-141: the gateway's computer's row, ${state}`, async ({ page }) => {
        await openFixture(page, `${DESKTOP}&desktop=${state}`, "dark");
        await expect(desktopRow(page).getByTestId("desktop-word")).toHaveText(word);
        if (state === "live" || state === "working")
          await painted(desktopRow(page).locator(".desktop-screen canvas"));
        else await expect(desktopRow(page).locator("canvas")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`computer-desktop-${state}-dark-${size.name}.png`);
      });
    test("F-142: one press fills the window with the computer's screen; Take control", async ({
      page,
    }) => {
      await openFixture(page, `${DESKTOP}&desktop=live`, "dark");
      await painted(desktopRow(page).locator(".desktop-screen canvas"));
      await desktopRow(page).getByRole("button", { name: /awake/ }).click();
      const full = page.getByRole("dialog");
      await expect(full.getByRole("button", { name: "Watching" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await painted(full.locator(".desktop-screen canvas"));
      await settle(page);
      await expect(page).toHaveScreenshot(`computer-desktop-full-dark-${size.name}.png`);
      await full.getByRole("button", { name: "Take control" }).click();
      await expect(full.getByRole("button", { name: "Take control" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await painted(full.locator(".desktop-screen canvas"));
      await settle(page);
      await expect(page).toHaveScreenshot(`computer-desktop-control-dark-${size.name}.png`);
    });
  });
}
