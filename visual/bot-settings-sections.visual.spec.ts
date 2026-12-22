// One settings screen per bot (#3599), at 1440 and at phone width, light and dark: the bot's
// Settings open on Instructions, then Memory, Permissions, Model, Notifications and Routines, then
// a short group for the rest. The Work pane has no Instructions tab: How it works and Personality
// open from the first section. The fixture is made the engine's (visual/bots-helpers.ts), with the
// desktop's notifications.
import { test } from "@playwright/test";
import { BOT_SETTINGS_SECTIONS } from "../packages/ui/src/bots/settings-sections.ts";
import { onEngine, openInstructions } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WORK = `scene=main&${OTTO_DISK}&access=admin&panel=open&notify=on`;
const PANE = `${WORK}&tab=settings`;

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  for (const theme of THEMES)
    test.describe(`bot settings sections ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3970: Library waits for the first visit to bot settings and keeps the editor after Back", async ({
        page,
      }) => {
        await openFixture(page, `${WORK}&tab=files`, theme);
        await onEngine(page);
        const pane = page.getByTestId("work-panel");
        const gear = pane.getByRole("button", { name: /^Bot settings/ });
        await expect(gear).toBeVisible();
        await expect(pane.getByTestId("bot-settings")).toHaveCount(0);
        await gear.click();
        const title = pane.getByRole("heading", { name: "Settings", exact: true });
        await expect(title).toBeFocused();
        const settings = await openInstructions(page);
        const editor = settings.getByRole("textbox", { name: "Edit AGENTS.md" });
        await editor.fill("Use short names.");
        await pane.getByRole("button", { name: "Back", exact: true }).click();
        await expect(gear).toBeFocused();
        await gear.click();
        await expect(title).toBeFocused();
        await expect(editor).toHaveValue("Use short names.");
      });

      test("#3599: the bot's Settings open on Instructions, the six sections in order, and the Work pane has no Instructions tab", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        const settings = page.getByRole("region", { name: "Bot settings" });
        const sections = settings.getByRole("region");
        await expect(sections).toHaveCount(BOT_SETTINGS_SECTIONS.length);
        expect(
          await sections.evaluateAll((all) => all.map((each) => each.getAttribute("aria-label"))),
        ).toEqual([...BOT_SETTINGS_SECTIONS]);
        // What a person comes to change is first: the job, How it works and Personality.
        const first = sections.first();
        await expect(first.getByRole("heading", { name: "Instructions" })).toBeVisible();
        await expect(first.getByTestId("bot-job")).toBeVisible();
        await expect(first.getByRole("button", { name: /^How it works/ })).toBeVisible();
        await expect(first.getByRole("button", { name: /^Personality/ })).toBeVisible();
        await expect(settings.getByRole("heading", { name: "More", exact: true })).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`bot-settings-sections-${theme}-${size.name}.png`);

        await page.getByRole("button", { name: "Back", exact: true }).click();
        const tabs = page.getByRole("tablist", { name: "Work" }).getByRole("tab");
        await expect(tabs).toHaveText(["Library", "Details"]);
        await expect(page.getByRole("tab", { name: /^Instructions/ })).toHaveCount(0);
      });

      test("#3599: How it works opens the editor as a page of Settings, and Back returns to its row", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        const settings = await openInstructions(page);
        await expect(settings.getByTestId("instructions-AGENTS.md")).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`bot-settings-how-it-works-${theme}-${size.name}.png`);
        await settings.getByRole("button", { name: "Back to settings" }).click();
        await expect(settings.getByRole("button", { name: /^How it works/ })).toBeFocused();
      });

      test("#3599: Routines opens the Routines view on this bot's routines", async ({ page }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await page
          .getByRole("region", { name: "Routines" })
          .getByRole("button", { name: "Routines" })
          .click();
        await expect(page.getByTestId("work-panel")).toBeHidden();
        await expect(page.getByRole("heading", { name: /Routines/ }).first()).toBeVisible();
      });
    });
