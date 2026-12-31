// The title bar, the update button, the Settings gear and the gateway's name
// (docs/design/titlebar.md).
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";

const DESKTOP = SIZES.find((s) => s.name === "1440")!;
const PHONE = SIZES.find((s) => s.phone)!;

const brand = (page: Page) => page.locator('[data-testid="brand"]:visible');
const updateButton = (page: Page) => page.locator(".update-button:visible");
const panel = (page: Page) => page.locator('[data-testid="update-panel"]:popover-open');
const card = (page: Page) => page.getByRole("button", { name: /Open the gateway menu\.$/ });
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }).clawtrateFixture.sent
      .filter((command) => command.type === "nameGateway")
      .map((command) => ({ ...command })),
  );

/**
 * Where the fixture's bots live, for what a restart does to them (#4044): only on another
 * computer (`elsewhere`), or on this computer's own engine with Otto's run going (`here`), Pip's
 * too (`second`), none (`ended`) or Otto's again (`first`).
 */
const setFixture = (page: Page, move: "elsewhere" | "here" | "second" | "ended" | "first") =>
  page.evaluate((move) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      if (move === "elsewhere")
        return {
          ...state,
          connection: {
            ...state.connection,
            engine: true,
            computer: "studio",
            otherComputer: {
              name: "studio",
              host: "studio.example.net",
              current: true,
              here: "this Mac",
            },
          },
          botHomeId: "studio",
          botHomes: [
            {
              id: "here",
              name: "this Mac",
              kind: "here",
              current: false,
              connected: true,
              bots: [],
              tasksByBot: {},
            },
            {
              id: "studio",
              name: "studio",
              kind: "code",
              current: true,
              connected: true,
              bots: state.bots,
              tasksByBot: state.tasksByBot,
            },
          ],
        };
      const id = (name: string) => state.bots.find((bot) => bot.name === name)!.id;
      const going =
        move === "ended" ? [] : move === "second" ? [id("Otto"), id("Pip")] : [id("Otto")];
      return {
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          bundledEngine: true,
          computer: "this Mac",
        },
        // Each going bot's first task runs; no other task does.
        tasksByBot: Object.fromEntries(
          Object.entries(state.tasksByBot).map(([botId, tasks]) => [
            botId,
            tasks.map((task, index) => ({
              ...task,
              status:
                going.includes(botId) && index === 0
                  ? ("running" as const)
                  : task.status === "running"
                    ? ("idle" as const)
                    : task.status,
            })),
          ]),
        ),
      };
    });
  }, move);

for (const size of [DESKTOP, PHONE])
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-523: Clawtrate's mark and name, with the Beta pill on a Beta build", async ({
        page,
      }) => {
        await openFixture(page, "scene=main&updates=not-checked&buildTrack=nightly", theme);
        await showList(page);
        await expect(brand(page)).toHaveCount(1);
        await expect(brand(page).getByRole("img")).toHaveCount(0);
        await expect(brand(page)).toContainText("Clawtrate");
        await expect(brand(page).getByText("Beta", { exact: true })).toBeVisible();
        if (size.phone) {
          await expect(page.getByTestId("titlebar")).toBeHidden();
          // The name is still read in the one-pane layout, only not drawn.
          await expect(brand(page).locator(".brand-name")).toHaveCSS("position", "absolute");
        } else {
          const bar = page.getByTestId("titlebar");
          await expect(bar).toHaveCSS("-webkit-app-region", "drag");
          await expect(bar).toHaveCSS("height", "40px");
        }
        await settle(page);
        await expect(page.locator(size.phone ? ".rail-top" : ".titlebar")).toHaveScreenshot(
          `titlebar/brand-${size.name}-${theme}.png`,
        );
      });

      test("F-523: the window with the title bar, a ready update and a named gateway", async ({
        page,
      }) => {
        await openFixture(
          page,
          `gateway=on&scene=main&${OTTO_DISK}&panel=closed&updates=ready&buildTrack=nightly&gatewayName=Devbox`,
          theme,
        );
        await expect(page.getByTestId("transcript-turn").first()).toBeVisible();
        // The phone shows the list, where the brand is.
        await showList(page);
        await settle(page);
        await expect(page).toHaveScreenshot(`titlebar/window-${size.name}-${theme}.png`);
      });

      test("F-525: a gear named Settings opens Settings, and focus comes back to it", async ({
        page,
      }) => {
        await openFixture(page, "gateway=on&scene=main", theme);
        await showList(page);
        const gear = page.getByRole("button", { name: "Settings", exact: true });
        await expect(gear).toBeVisible();
        await expect(gear).toHaveAttribute("title", /^Settings \((⌘|Ctrl\+),\)$/);
        const box = await gear.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(size.phone ? 40 : 32);
        // Reached from the card with Tab, it shows the focus ring.
        await card(page).focus();
        await page.keyboard.press("Tab");
        await expect(gear).toBeFocused();
        await expect(gear).not.toHaveCSS("outline-style", "none");
        await page.keyboard.press("Enter");
        await expect(settingsPage(page).first()).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(gear).toBeFocused();
      });

      test("F-526: naming the gateway from its menu shows the name over the address", async ({
        page,
      }) => {
        await openFixture(page, "gateway=on&scene=main", theme);
        await showList(page);
        const unnamed = await card(page).getAttribute("aria-label");
        const address = unnamed!.replace(/, connected\. Open the gateway menu\.$/, "");

        await card(page).click();
        await page.getByRole("menuitem", { name: "Name this gateway…" }).click();
        const dialog = page.getByRole("dialog", { name: "Name this gateway" });
        await expect(dialog).toHaveAccessibleDescription(
          new RegExp(
            `stays on this device and is never sent to the gateway\\.\\s*wss?://${address}`,
          ),
        );
        // The whole address the name is kept under, scheme included, not only host and port.
        await expect(dialog.locator(".rail-dialog-address")).toHaveText(
          new RegExp(`^wss?://${address.replace(/\./g, "\\.")}$`),
        );
        const field = dialog.getByRole("textbox", { name: "Name" });
        await expect(field).toBeFocused();
        await expect(field).toHaveAccessibleDescription("Leave it empty to show the address.");
        await expect(field).toHaveAttribute("maxlength", "40");
        // Escape keeps things as they were and gives focus back to the card.
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(card(page)).toBeFocused();

        await card(page).click();
        await page.getByRole("menuitem", { name: "Name this gateway…" }).click();
        await dialog.getByRole("textbox", { name: "Name" }).fill("Devbox");
        await settle(page);
        await expect(dialog).toHaveScreenshot(`titlebar/rename-${size.name}-${theme}.png`);
        await page.keyboard.press("Enter");
        await expect(dialog).toHaveCount(0);
        await expect(card(page)).toHaveAccessibleName("Devbox, connected. Open the gateway menu.");
        await expect(card(page)).toBeFocused();
        await expect(page.locator(".gateway-pill-text strong")).toHaveText("Devbox");
        await expect(page.locator(".gateway-pill-text span")).toHaveText(address);
        expect(await sent(page)).toEqual([
          { type: "nameGateway", gatewayUrl: expect.stringContaining(address), name: "Devbox" },
        ]);
        await settle(page);
        await expect(page.locator(".rail-footer")).toHaveScreenshot(
          `titlebar/named-card-${size.name}-${theme}.png`,
        );

        // Renaming starts from the name; an empty name shows the address again.
        await card(page).click();
        await expect(page.getByRole("menu").getByText(/^Devbox$/)).toBeVisible();
        await page.getByRole("menuitem", { name: "Rename gateway…" }).click();
        const rename = page.getByRole("dialog", { name: "Rename gateway" });
        await expect(rename.getByRole("textbox", { name: "Name" })).toHaveValue("Devbox");
        await rename.getByRole("textbox", { name: "Name" }).fill("");
        await rename.getByRole("button", { name: "Save" }).click();
        await expect(card(page)).toHaveAccessibleName(unnamed!);
      });
    });

// The update button: what each state says, and what pressing it does.
const STATES: Array<[fixture: string, text: string, press: "updates" | "panel" | "none"]> = [
  ["offered", "Update available", "panel"],
  ["downloading", "Downloading 30%", "updates"],
  ["inspecting", "Checking download…", "updates"],
  ["ready", "Restart to Update", "panel"],
  ["verified", "Update downloaded", "updates"],
  ["preparing", "Restarting…", "none"],
  ["handing-off", "Restarting…", "none"],
  ["handed-to-system", "Installs on quit", "updates"],
  ["handoff-unconfirmed", "Update unconfirmed", "updates"],
  ["installer-failed", "Couldn't install", "updates"],
  ["failcheck", "Couldn't check", "updates"],
  ["faildl", "Download failed", "updates"],
];

for (const size of [DESKTOP, PHONE])
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const [fixture, text, press] of STATES)
        test(`F-524: the update button when ${fixture}`, async ({ page }) => {
          await openFixture(page, `scene=main&updates=${fixture}`, theme);
          // Restarting: one pane is all the bots going on, with no button to show.
          if (size.phone && press === "none") {
            await expect(page.getByTestId("restarting")).toBeVisible();
            return;
          }
          await showList(page);
          const button = updateButton(page);
          await expect(button).toHaveCount(1);
          // Its name starts with its words, which the phone's round form keeps in its tooltip.
          await expect(button).toHaveAccessibleName(new RegExp(`^${text}`));
          if (size.phone) await expect(button).toHaveAttribute("title", text);
          else await expect(button).toHaveText(text);
          await settle(page);
          if (!size.phone || theme === "dark")
            await expect(button).toHaveScreenshot(
              `titlebar/update-${fixture}-${size.name}-${theme}.png`,
            );
          if (press === "none") {
            await expect(button).toHaveAttribute("aria-disabled", "true");
            await button.click({ force: true });
            await expect(page.getByRole("dialog")).toHaveCount(0);
            await expect(page.getByRole("alertdialog")).toHaveCount(0);
          } else if (press === "updates") {
            await expect(button).toHaveAccessibleName(/\. Open Updates$/);
            await button.click();
            await expect(page.locator(".updates-section")).toBeVisible();
            await escapeSettings(page);
            await expect(button).toBeFocused();
          } else {
            // The update's panel under the button, with one action; Escape gives focus back.
            const action = fixture === "ready" ? "Restart" : "Download";
            await button.click();
            await expect(panel(page)).toContainText("Clawtrate 0.2.0");
            await expect(panel(page).getByRole("button")).toHaveText([action]);
            await expect(panel(page).getByRole("button")).toBeFocused();
            await page.keyboard.press("Escape");
            await expect(panel(page)).toHaveCount(0);
            await expect(button).toBeFocused();
            await button.click();
            await panel(page).getByRole("button", { name: action, exact: true }).click();
            await expect(panel(page)).toHaveCount(0);
            await expect(updateButton(page)).toHaveAccessibleName(
              fixture === "ready" ? /^Restarting…/ : /^Restart to Update/,
            );
            // Neither opens Settings. Two frames first, so a wrong open after the reply would
            // already show.
            await settle(page);
            await expect(page.locator(".updates-section")).toHaveCount(0);
          }
        });
    });

for (const size of SIZES)
  test.describe(`The update panel at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const count of [3, 4, 27])
      test(`#6836: read all ${count} changes without restarting or losing a draft`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `access=write&scene=main&${OTTO_DISK}&panel=closed&updates=ready&buildTrack=nightly&whatsNew=${count}`,
          "dark",
        );
        await setFixture(page, "here");
        const draft = page.getByTestId("composer-input");
        await draft.fill("Keep this draft");
        await showList(page);
        await updateButton(page).click();
        const popup = panel(page);
        const restart = popup.getByRole("button", { name: "Restart", exact: true });
        await expect(restart).toBeFocused();
        await expect(restart).toHaveAttribute("data-variant", "primary");
        await expect(popup.getByRole("listitem")).toHaveCount(4);
        const more = popup.getByRole("button", { name: /more changes?$/ });
        await settle(page);
        await expect(popup).toHaveScreenshot(`titlebar/changes-${count}-${size.name}-dark.png`);
        if (count === 3) {
          await expect(more).toHaveCount(0);
          await page.keyboard.press("Escape");
        } else {
          await expect(more).toHaveAccessibleName(
            count === 4 ? "1 more change" : "24 more changes",
          );
          await page.keyboard.press("Shift+Tab");
          await expect(more).toBeFocused();
          if (count === 4) await more.click();
          else await page.keyboard.press("Enter");
          await expect(popup).toHaveCount(0);
          await expect(page.getByTestId("update-changes")).toBeFocused();
          await expect(page.getByTestId("update-changes")).toBeInViewport();
          const lines = page.getByTestId("whats-new").getByRole("listitem");
          await expect(lines).toHaveCount(count + 1);
          await expect(lines.last()).toHaveText(`Another change ${count}`);
          await escapeSettings(page);
        }
        await expect(updateButton(page)).toHaveAccessibleName(/^Restart to Update/);
        if (size.phone)
          await page.locator('[data-testid="task"][data-key="agent:otto:disk-space"]').click();
        await expect(draft).toHaveValue("Keep this draft");
      });
  });

test.describe("1440 dark", () => {
  test.use(contextFor(DESKTOP, "dark"));

  for (const [query, why] of [
    ["updates=not-checked", "a Stable build"],
    ["updates=dev", "a development build"],
    ["updates=invalid&buildTrack=nightly", "a version that can't be read"],
    ["scene=main", "no update source at all"],
  ])
    test(`F-523: ${why} shows no Beta pill`, async ({ page }) => {
      await openFixture(page, `scene=main&${query}`, "dark");
      await expect(brand(page)).toContainText("Clawtrate");
      await expect(brand(page).getByText("Beta", { exact: true })).toHaveCount(0);
    });

  for (const state of ["not-checked", "checking", "nothing-newer", "pending", "preferences", "dev"])
    test(`F-524: no update button while the update says nothing (${state})`, async ({ page }) => {
      await openFixture(page, `scene=main&updates=${state}`, "dark");
      await expect(page.getByTestId("titlebar")).toBeVisible();
      await expect(updateButton(page)).toHaveCount(0);
    });

  test("F-524: the button's new state is said once, without Open Updates", async ({ page }) => {
    await openFixture(page, "scene=main&updates=offered", "dark");
    await expect(page.getByTestId("update-announcer")).toHaveText(
      "Update available: Clawtrate 0.2.0",
    );
  });

  for (const [refusal, said] of [
    ["busy", "Another update action is in progress."],
    ["stale", "This offer is no longer current."],
    ["invalid", "Couldn't start the restart."],
    ["silent", "Couldn't get a reply to the restart request."],
  ] as const)
    test(`F-524: a restart the host refuses (${refusal}) opens Updates, which says why`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&updates=ready&restart=${refusal}`, "dark");
      await updateButton(page).click();
      await panel(page).getByRole("button", { name: "Restart", exact: true }).click();
      await expect(page.locator(".updates-section")).toBeVisible();
      await expect(page.locator(".updates-section")).toContainText(said);
      // #385: the page came with those words, which a screen reader can skip: this line was there.
      await expect(page.getByTestId("update-announcer")).toHaveText(said);
    });

  test("F-524: an update shows itself in a panel: the version, how far behind, what it adds", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&updates=offered&buildTrack=nightly", "dark");
    await updateButton(page).click();
    await expect(panel(page).getByRole("heading")).toHaveText(/^Clawtrate 0\.2\.0/);
    await expect(panel(page)).toContainText("2 updates newer than yours");
    // The newest lines of what the builds add, newest first, a few at most.
    await expect(panel(page).getByRole("listitem")).toHaveText([
      "Settings shows what an update adds",
      "The download page lists what each beta added",
      "Conversations hide a bot's thinking unless you turn it on",
    ]);
    await expect(panel(page).getByRole("button")).toHaveText(["2 more changes", "Download"]);
    await settle(page);
    await expect(panel(page)).toHaveScreenshot("titlebar/panel-offered-1440-dark.png");
    // It settles in, and stands still with reduced motion.
    await expect(panel(page)).not.toHaveCSS("transition-duration", /^0s/);
    await panel(page).getByRole("button", { name: "2 more changes" }).click();
    await expect(page.getByTestId("whats-new").nth(1).getByRole("listitem")).toHaveText([
      "iPhone Settings can show chats from Discord, Telegram and others",
      "Holding a message on a touch screen opens its actions",
    ]);
    await escapeSettings(page);
    await expect(updateButton(page)).toHaveAccessibleName(/^Update available/);
    await openFixture(page, "scene=main&updates=offered&buildTrack=nightly&motion=reduce", "dark");
    await updateButton(page).click();
    await expect(panel(page)).toHaveCSS("transition-duration", /^0s/);
  });

  test("F-524: Restart shows the bots going on, and the app reopens on the same conversation", async ({
    page,
  }) => {
    await openFixture(page, "gateway=on&scene=main&updates=ready&buildTrack=nightly", "dark");
    await page.getByTestId("bot").filter({ hasText: "Pip" }).first().click();
    await expect(page.locator(".title-pill-name")).toHaveText("Pip");
    await updateButton(page).click();
    await expect(panel(page)).toContainText("Your bots keep working while Clawtrate updates.");
    await settle(page);
    await expect(panel(page)).toHaveScreenshot("titlebar/panel-ready-1440-dark.png");
    await panel(page).getByRole("button", { name: "Restart", exact: true }).click();
    const restarting = page.getByTestId("restarting");
    await expect(restarting).toContainText("Your bots keep working while Clawtrate updates.");
    // The person's own bots, each in its real state: Otto works, the others are calm.
    const bots = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { getState: () => ClawtrateState } }
      ).clawtrateFixture.getState(),
    );
    const expected = bots.bots
      .slice(0, 7)
      .map(
        (bot) =>
          `${bot.name}, ${bots.tasksByBot[bot.id]?.some((t) => t.status === "running") ? "working" : "idle"}`,
      );
    expect(expected).toContain("Otto, working");
    expect(expected.some((name) => name.endsWith(", idle"))).toBe(true);
    await expect(restarting.getByRole("img")).toHaveCount(expected.length);
    for (const [index, name] of expected.entries())
      await expect(restarting.getByRole("img").nth(index)).toHaveAccessibleName(name);
    await settle(page);
    await expect(page).toHaveScreenshot("titlebar/restarting-1440-dark.png");
    // Reopened, it lands where it was.
    await page.reload();
    await page.locator(".app").waitFor();
    await expect(page.locator(".title-pill-name")).toHaveText("Pip");
  });

  for (const size of [DESKTOP, PHONE])
    test.describe(`${size.name}`, () => {
      test.use(contextFor(size, "dark"));

      test(`#4044: with the bots only on another computer, Restart says they go on (${size.name})`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&updates=ready&buildTrack=nightly", "dark");
        await setFixture(page, "elsewhere");
        await showList(page);
        await updateButton(page).click();
        await expect(panel(page)).toContainText("Your bots keep working while Clawtrate updates.");
        await expect(panel(page)).not.toContainText("when Clawtrate restarts");
        await settle(page);
        await expect(panel(page)).toHaveScreenshot(
          `titlebar/panel-elsewhere-${size.name}-dark.png`,
        );
        await panel(page).getByRole("button", { name: "Restart", exact: true }).click();
        const restarting = page.getByTestId("restarting");
        await expect(restarting).toContainText("Your bots keep working while Clawtrate updates.");
        await settle(page);
        await expect(page).toHaveScreenshot(`titlebar/restarting-elsewhere-${size.name}-dark.png`);
      });

      test(`#4044: with a run going on this computer's engine, Restart says it stops (${size.name})`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&updates=ready&buildTrack=nightly", "dark");
        await setFixture(page, "here");
        await showList(page);
        await updateButton(page).click();
        await expect(panel(page)).toContainText("1 run on this Mac stops when Clawtrate restarts.");
        await expect(panel(page)).not.toContainText("Your bots keep working");
        await expect(panel(page)).not.toContainText("Or leave it");
        await settle(page);
        await expect(panel(page)).toHaveScreenshot(`titlebar/panel-here-${size.name}-dark.png`);
        // While the panel is open: a second run starts, then both end.
        await setFixture(page, "second");
        await expect(panel(page)).toContainText("2 runs on this Mac stop when Clawtrate restarts.");
        await setFixture(page, "ended");
        await expect(
          panel(page).getByRole("button", { name: "Restart", exact: true }),
        ).toBeVisible();
        await expect(panel(page)).not.toContainText("when Clawtrate restarts");
        await expect(panel(page)).not.toContainText("Your bots keep working");
        await setFixture(page, "first");
        await expect(panel(page)).toContainText("1 run on this Mac stops when Clawtrate restarts.");
        await panel(page).getByRole("button", { name: "Restart", exact: true }).click();
        const restarting = page.getByTestId("restarting");
        await expect(restarting).toContainText("1 run on this Mac stops when Clawtrate restarts.");
        await expect(restarting).not.toContainText("Your bots keep working");
        await settle(page);
        await expect(page).toHaveScreenshot(`titlebar/restarting-here-${size.name}-dark.png`);
      });

      test(`#5276: beside Restart, that the update also installs by itself, only while a run would stop (${size.name})`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&updates=ready&buildTrack=nightly&leave=on", "dark");
        await setFixture(page, "here");
        await showList(page);
        await updateButton(page).click();
        await expect(panel(page)).toContainText(
          "1 run on this Mac stops when Clawtrate restarts. Or leave it. It installs by itself while you're away and no bot is working or waiting for you.",
        );
        await settle(page);
        await expect(panel(page)).toHaveScreenshot(`titlebar/panel-leave-it-${size.name}-dark.png`);
        await setFixture(page, "ended");
        await expect(panel(page)).not.toContainText("Or leave it");
      });
    });

  test("F-524: while a download runs, the update button still opens Updates", async ({ page }) => {
    await openFixture(page, "scene=main&updates=offered&download=hold", "dark");
    await updateButton(page).click();
    await panel(page).getByRole("button", { name: "Download", exact: true }).click();
    await expect(updateButton(page)).toHaveAccessibleName(/^Downloading/);
    await expect(page.locator(".updates-section")).toHaveCount(0);
    await expect(updateButton(page)).not.toHaveAttribute("aria-disabled", "true");
    await updateButton(page).click();
    await expect(page.locator(".updates-section")).toBeVisible();
    await expect(page.locator(".updates-section progress")).toBeVisible();
  });

  test.describe("phone", () => {
    test.use(contextFor(PHONE, "dark"));
    test("F-524: with nothing to return to, closing Settings focuses a control that is shown", async ({
      page,
    }) => {
      await openFixture(page, "scene=main&updates=offered", "dark");
      await showList(page);
      // Nothing has focus, so Settings has no opener to give it back to.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("ControlOrMeta+,");
      await expect(settingsPage(page).first()).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            return !!el && el !== document.body && el.getClientRects().length > 0;
          }),
        )
        .toBe(true);
    });
  });

  test("F-524: Restarting turns, and stands still with reduced motion", async ({ page }) => {
    await openFixture(page, "scene=main&updates=preparing", "dark");
    await expect(page.locator(".update-spin:visible")).not.toHaveCSS("animation-name", "none");
    await openFixture(page, "scene=main&updates=preparing&motion=reduce", "dark");
    await expect(page.locator(".update-spin:visible")).toHaveCSS("animation-name", "none");
  });

  test("F-526: a name given before shows on the card and in the menu", async ({ page }) => {
    await openFixture(page, "gateway=on&scene=main&gatewayName=Devbox", "dark");
    await expect(card(page)).toHaveAccessibleName("Devbox, connected. Open the gateway menu.");
    await card(page).click();
    await expect(page.getByRole("menuitem", { name: "Rename gateway…" })).toBeVisible();
  });
});

// A press on window-drag area moves the window and never reaches the page. Only the real app
// shows that (e2e-updates presses with the system's mouse), but the computed style says what is
// drag area: the bands that move the window are there, and while anything is open over the
// window, nothing is.
const dragging = (page: Page) =>
  page.evaluate(() => {
    const drags = (el: Element, pseudo?: string) =>
      getComputedStyle(el, pseudo).getPropertyValue("-webkit-app-region") === "drag";
    return [
      ...[...document.querySelectorAll("body *")]
        .filter((el) => drags(el))
        .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`),
      ...[...document.querySelectorAll("dialog[open]")]
        .filter((el) => drags(el, "::backdrop"))
        .map(() => "a dialog's backdrop"),
    ];
  });
/** The elements that start a drag band: they drag, their parent doesn't. */
const bands = (page: Page) =>
  page.evaluate(() => {
    const drags = (el: Element) =>
      getComputedStyle(el).getPropertyValue("-webkit-app-region") === "drag";
    return [...document.querySelectorAll("body *")]
      .filter((el) => drags(el) && !drags(el.parentElement!))
      .map((el) => el.classList[0]);
  });

test.describe("window dragging", () => {
  test.use(contextFor(DESKTOP, "dark"));

  test("F-524: the connection screen's top edge drags the window", async ({ page }) => {
    await openFixture(page, "scene=connecting&engine=on", "dark");
    expect(await bands(page)).toEqual(["connect-drag"]);
  });

  for (const [what, query, open] of [
    [
      "the title bar's update panel",
      "scene=main&updates=ready",
      async (page: Page) => {
        await updateButton(page).click();
        await expect(panel(page)).toBeVisible();
        // A native popover is visible before its toggle event runs. The panel
        // takes focus and the window drops its drag regions on that event.
        await expect(panel(page).getByRole("button", { name: "Restart" })).toBeFocused();
      },
    ],
    [
      "the restart confirmation asked from that panel",
      `gateway=on&scene=stopped-not-sent&${OTTO_DISK}&updates=ready`,
      async (page: Page) => {
        await updateButton(page).click();
        await panel(page).getByRole("button", { name: "Restart", exact: true }).click();
        await expect(page.getByRole("alertdialog", { name: "Restart to update?" })).toBeVisible();
      },
    ],
    [
      "a bot's menu",
      "scene=main",
      async (page: Page) => {
        await page.getByTestId("bot").first().click({ button: "right" });
        await expect(page.getByRole("menu")).toBeVisible();
      },
    ],
    [
      "the gateway's rename dialog",
      "gateway=on&scene=main",
      async (page: Page) => {
        await card(page).click();
        await page.getByRole("menuitem", { name: "Name this gateway…" }).click();
        await expect(page.getByRole("dialog", { name: "Name this gateway" })).toBeVisible();
      },
    ],
    [
      "Work in the whole window",
      `scene=artifact-pane&${OTTO_DISK}&panel=closed`,
      async (page: Page) => {
        await page
          .getByTestId("bot-file")
          .filter({ has: page.getByText("reviews-draft.pdf", { exact: true }) })
          .locator(".bot-file-open")
          .click();
        await page
          .getByTestId("artifact-reader")
          .getByRole("button", { name: "Show in the whole window" })
          .click();
        await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      },
    ],
  ] as const)
    test(`F-524: the bands drag the window, and nothing does under ${what}`, async ({ page }) => {
      await openFixture(page, query, "dark");
      // Each band that should drag does, so the check below can't pass by losing them.
      expect(await bands(page)).toEqual(["titlebar", "rail-top", "conversation-header"]);
      await open(page);
      expect(await dragging(page)).toEqual([]);
      // Closed, the bands drag again.
      await page.keyboard.press("Escape");
      await expect.poll(() => bands(page)).toEqual(["titlebar", "rail-top", "conversation-header"]);
    });

  test.describe("1100", () => {
    test.use({ viewport: { width: 1100, height: 700 } });
    test("F-524: nothing drags the window under the Work drawer and its dimmed side", async ({
      page,
    }) => {
      await openFixture(page, "scene=main", "dark");
      expect(await bands(page)).toEqual(["titlebar", "rail-top", "conversation-header"]);
      await page.getByRole("button", { name: "Show work panel" }).click();
      await expect(page.getByRole("dialog", { name: "Work" })).toBeVisible();
      expect(await dragging(page)).toEqual([]);
    });
  });
});

// The Mac app's window controls stay the same size in points at any zoom. The full title row
// keeps the first 80 × 40 points of the window for them, so no control a press reaches may show
// there. Each CSS px of that corner is pressed in turn, as hit testing sees it, so a row
// scrolled out of sight under a header doesn't count.
const CONTROLS = { width: 80, height: 40 };
const inControls = (page: Page, zoom: number) =>
  page.evaluate(
    ({ width, height }) => {
      const found = new Set<string>();
      for (let x = 0; x < width; x++)
        for (let y = 0; y < height; y++) {
          const hit = document
            .elementFromPoint(x, y)
            ?.closest(
              'a[href], button, input, select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])',
            );
          if (hit) found.add(hit.getAttribute("aria-label") ?? hit.textContent!.trim());
        }
      return [...found];
    },
    { width: CONTROLS.width / zoom, height: CONTROLS.height / zoom },
  );

// A 600 × 560 point window at 100%, and a 900 × 560 one zoomed in to 200%: both one pane.
for (const [zoom, points] of [
  [1, { width: 600, height: 560 }],
  [2, { width: 900, height: 560 }],
] as const)
  test.describe(`Mac app at ${zoom * 100}%`, () => {
    test.use(
      contextFor({ name: "mac", width: points.width / zoom, height: points.height / zoom }, "dark"),
    );

    test("F-738: one pane keeps a title row for the window controls and drags by it", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&host=mac&zoom=${zoom}`);
      const bar = page.getByTestId("titlebar");
      await expect(page.getByRole("button", { name: "Back to bots" })).toBeVisible();
      await expect(bar).toHaveCSS("-webkit-app-region", "drag");
      expect(await bar.boundingBox()).toEqual({
        x: 0,
        y: 0,
        width: points.width / zoom,
        height: CONTROLS.height / zoom,
      });
      expect(await inControls(page, zoom)).toEqual([]);
      await settle(page);
      await expect(page).toHaveScreenshot(`titlebar/mac-one-pane-${zoom * 100}-chat-dark.png`);

      await showList(page);
      await expect(page.getByTestId("bot-list")).toBeVisible();
      expect(await inControls(page, zoom)).toEqual([]);
      await settle(page);
      await expect(page).toHaveScreenshot(`titlebar/mac-one-pane-${zoom * 100}-list-dark.png`);
    });
  });

for (const size of [DESKTOP, PHONE])
  test.describe(`${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));

    for (const updates of ["offered", "nothing-newer", "failcheck"])
      test(`F-748: the engine is behind when the app reports ${updates}`, async ({ page }) => {
        await openFixture(
          page,
          `scene=main&engine=on&engineupdate=working&panel=closed&${OTTO_DISK}&updates=${updates}`,
          "dark",
        );
        await showList(page);
        const button = updateButton(page);
        await button.click();
        const surface =
          updates === "failcheck" ? page.getByTestId("updates-computers") : panel(page);
        await expect(surface).toBeVisible();
        await expect(surface).toContainText("Clawtrate 0.1.0 is available for Devbox");
        await expect(surface.getByRole("button", { name: "Update now" })).toBeVisible();
        // Otto is at work, so the engine updates once he finishes (F-790).
        if (updates === "nothing-newer") {
          await expect(button).toHaveAccessibleName("Update Devbox");
          await expect(surface.getByRole("button")).toHaveText([
            "Update when it finishes",
            "Update now",
          ]);
        }
        // Beside the app's own Download, the engine's buttons are grey: one filled on a card.
        if (updates === "offered") {
          await expect(surface.getByRole("button")).toHaveText([
            "Download",
            "Update when it finishes",
            "Update now",
          ]);
          await expect(surface.locator('[data-variant="primary"]')).toHaveText(["Download"]);
        }
        await settle(page);
        await expect(surface).toHaveScreenshot(`titlebar/engine-${updates}-${size.name}-dark.png`);
        if (updates === "failcheck") await escapeSettings(page);
        else await page.keyboard.press("Escape");
        await expect(button).toBeFocused();
      });
  });
