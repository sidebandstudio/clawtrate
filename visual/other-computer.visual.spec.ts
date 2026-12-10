// Bots on another computer, each panel of its design, dark, at 1440 and at phone width: the way in
// in Settings › Computer, the sheet with a link pasted and with "Where do I get one?" unfolded, the
// other computer connected, Forget's question, and the window while it can't be reached or let
// this Mac go. The host is the desktop app on its engine (`?other=`, the fixture's
// `other-computer.ts`); every address and code is made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const LINK = "clawtrate://pair?host=studio.example.net&code=PICTURESONLYABCDEFGH";

/** The fixture on this Mac's engine; `other` puts the app on the other computer's bots. */
async function open(page: Page, other?: Partial<ClawtrateState["connection"]>, bots = true) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`);
  await page.evaluate(
    ({ other, bots }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        ...(bots ? {} : { bots: [], tasksByBot: {} }),
        discovery: bots ? state.discovery : { ...state.discovery, tasksRead: null },
        connection: {
          ...state.connection,
          engine: true,
          computer: other ? "studio" : "this Mac",
          ...(other
            ? {
                otherComputer: {
                  name: "studio",
                  host: "studio.example.net",
                  current: true,
                  here: "this Mac",
                },
                ...other,
              }
            : {}),
        },
      }));
    },
    { other: other ?? null, bots },
  );
}

async function computer(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings
    .getByRole("button", { name: /^Computer/ })
    .first()
    .click();
  return settings;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Bots on another computer at ${size.name}`, () => {
    test.use(contextFor(size));

    test("1: the way in, one quiet row in Settings › Computer", async ({ page }) => {
      await open(page);
      const settings = await computer(page);
      const row = settings.getByTestId("other-way-in");
      await expect(row.getByText("Bots on another computer?")).toBeVisible();
      await expect(row.getByText("Use this Mac to work with them.")).toBeVisible();
      await picture(page, `other-computer-way-in-dark-${size.name}.png`);
    });

    test("2: a pasted link says where it leads before anything connects", async ({ page }) => {
      await open(page);
      const settings = await computer(page);
      await settings.getByTestId("other-way-in").getByRole("button", { name: "Connect" }).click();
      const sheet = page.getByTestId("other-computer");
      await expect(
        sheet.getByRole("heading", { name: "Connect to another computer" }),
      ).toBeVisible();
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await expect(
        sheet.getByText("It leads to studio.example.net, over an encrypted connection."),
      ).toBeVisible();
      await picture(page, `other-computer-sheet-dark-${size.name}.png`);
    });

    test("3: Where do I get one? unfolds to the two places", async ({ page }) => {
      await open(page);
      const settings = await computer(page);
      await settings.getByTestId("other-way-in").getByRole("button", { name: "Connect" }).click();
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("button", { name: "Where do I get one?" }).click();
      await expect(sheet.getByText("Clawtrate is open on that computer")).toBeVisible();
      await expect(sheet.getByText("It runs there with no window")).toBeVisible();
      await picture(page, `other-computer-where-dark-${size.name}.png`);
    });

    test("Connect pressed: the app works with that computer's bots, and Settings says which", async ({
      page,
    }) => {
      await open(page);
      const settings = await computer(page);
      await settings.getByTestId("other-way-in").getByRole("button", { name: "Connect" }).click();
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await sheet.getByRole("button", { name: "Connect" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(settings.getByText("Your bots run on studio")).toBeVisible();
    });

    test("4: connected, with the way back and a phone's code there", async ({ page }) => {
      await open(page, { status: "connected" });
      const settings = await computer(page);
      const card = settings.getByTestId("other-connected");
      await expect(card.getByText("Your bots run on studio")).toBeVisible();
      await expect(card.getByText("Connected")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Use this Mac instead" })).toBeVisible();
      await expect(settings.getByRole("button", { name: "Forget studio…" })).toBeVisible();
      await picture(page, `other-computer-connected-dark-${size.name}.png`);
      await settings.getByRole("button", { name: "Make a code" }).click();
      await expect(settings.getByRole("button", { name: "Copy code" })).toBeVisible();
      await picture(page, `other-computer-phone-code-dark-${size.name}.png`);
    });

    test("Forget asks first, in the design's words", async ({ page }) => {
      await open(page, { status: "connected" });
      const settings = await computer(page);
      await settings.getByRole("button", { name: "Forget studio…" }).click();
      const ask = page.getByTestId("other-forget");
      await expect(ask.getByRole("heading", { name: "Forget studio?" })).toBeVisible();
      await expect(
        ask.getByText("This Mac will need a new setup code to connect again."),
      ).toBeVisible();
      await picture(page, `other-computer-forget-dark-${size.name}.png`);
    });

    test("5: can't reach it, keeps trying, says what to check, and Try now", async ({ page }) => {
      await open(page, { status: "reconnecting" }, false);
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByText("Can't reach studio", { exact: true })).toBeVisible();
      await expect(
        screen.getByText("Clawtrate keeps trying. Your bots keep running there."),
      ).toBeVisible();
      await expect(screen.getByText("Check that studio is on and online.")).toBeVisible();
      await expect(screen.getByText("Reconnecting…", { exact: true })).toBeVisible();
      // The bots are there, out of sight: the rail says nothing of them.
      await expect(page.getByTestId("bot-list")).not.toContainText("No bots");
      // The keyboard starts on the one thing to do; no way back to an empty Mac here.
      await expect(screen.getByRole("button", { name: "Try now" })).toBeFocused();
      await expect(screen.getByRole("button")).toHaveCount(1);
      // The app's frame stays: the rail's foot names the computer and its state; Settings stays.
      const foot = page.getByRole("button", { name: "studio" });
      await expect(foot).toContainText("Reconnecting…");
      // Being reached again needs nothing from the person: the foot's dot is grey, as the card's.
      await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "busy");
      await expect(page.getByRole("button", { name: /^Settings/ })).toBeVisible();
      await picture(page, `other-computer-cant-reach-dark-${size.name}.png`);
    });

    test("6: no longer connected, with one button: a new code", async ({ page }) => {
      await open(page, {
        status: "error",
        error: { code: "DEVICE_SESSION_ENDED", message: "", hint: null },
      });
      const screen = page.getByTestId("other-screen");
      await expect(screen.getByText("This Mac is no longer connected to studio")).toBeVisible();
      await expect(screen.getByRole("button", { name: "Paste a setup code" })).toBeFocused();
      await expect(screen.getByRole("button")).toHaveCount(1);
      const foot = page.getByRole("button", { name: "studio" });
      await expect(foot).toContainText("Not connected");
      await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "error");
      await expect(page.getByTestId("bot-list")).not.toContainText("No bots");
      await expect(page.getByRole("button", { name: /^Settings/ })).toBeVisible();
      await picture(page, `other-computer-ended-dark-${size.name}.png`);
    });

    test("a used code reads the design's words", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=used`);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, engine: true, computer: "this Mac" },
        }));
      });
      const settings = await computer(page);
      await settings.getByTestId("other-way-in").getByRole("button", { name: "Connect" }).click();
      const sheet = page.getByTestId("other-computer");
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(LINK);
      await sheet.getByRole("button", { name: "Connect" }).click();
      await expect(
        sheet.getByText(
          "This code couldn't be used. It may have been used already. Make a new one on that computer.",
        ),
      ).toBeVisible();
      await picture(page, `other-computer-used-dark-${size.name}.png`);
    });
  });
}
