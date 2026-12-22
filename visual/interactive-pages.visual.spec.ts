import { test } from "@playwright/test";
import { BUDGET } from "../tools/budget-page.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

for (const size of SIZES.filter((size) => size.phone || size.name === "1440")) {
  test.describe("Interactive pages " + size.name, () => {
    test.use(contextFor(size, "dark"));
    test("F-065 a published study page fits the conversation and expansion keeps the current answer", async ({
      page,
    }) => {
      const open = (scene: string) =>
        openFixture(page, `scene=${scene}&${OTTO_DISK}&access=admin&panel=closed`, "dark");
      await open("page-static");
      await expect(page.getByTestId("handed-page")).toHaveAttribute("data-state", "drawn");
      const staticFrame = page.getByTestId("handed-page").locator("iframe");
      await expect(staticFrame).toHaveAttribute("sandbox", "");
      const footer = staticFrame
        .contentFrame()
        .locator("footer")
        .filter({ hasText: "Reveal answer" });
      expect(
        await footer.evaluate((bar) => bar.getBoundingClientRect().bottom - innerHeight),
      ).toBeLessThanOrEqual(0);
      await settle(page);
      await expect(page).toHaveScreenshot("page-static-dark-" + size.name + ".png");
      await page.getByRole("button", { name: "Run in chat" }).click();
      await expect(staticFrame).toHaveCount(0);
      await page
        .getByTestId("interactive-page")
        .frameLocator("iframe")
        .getByRole("button", { name: "Reveal answer" })
        .click();
      await expect(
        page.getByTestId("interactive-page").frameLocator("iframe").getByRole("heading"),
      ).toHaveText("Mostly water ice.");
      await page.getByRole("button", { name: "Return to static preview" }).click();
      await expect(staticFrame).toHaveAttribute("sandbox", "");
      await open("page-study");
      const sheet = page.getByTestId("interactive-page");
      const surface = sheet.frameLocator("iframe");
      const face = surface.getByRole("heading");
      const reveal = surface.getByRole("button", { name: "Reveal answer" });
      await expect(face).toHaveText("What are Saturn’s rings made of?");
      await expect(surface.locator("svg defs > *")).toHaveCount(2);
      await expect(page.getByTestId("bot-file")).toHaveCount(0);
      await expect(sheet.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
      await expect(reveal).toBeInViewport();
      await settle(page);
      await expect(page).toHaveScreenshot("interactive-page-dark-" + size.name + ".png");
      await expect
        .poll(() =>
          surface
            .locator("html")
            .evaluate(
              (root) =>
                root.scrollWidth <= root.clientWidth + 1 &&
                root.scrollHeight <= root.clientHeight + 1,
            ),
        )
        .toBe(true);
      await reveal.click();
      await expect(face).toHaveText("Mostly water ice.");
      await sheet.getByRole("button", { name: "Expand page" }).click();
      await expect(sheet.locator("dialog:modal")).toBeVisible();
      await expect(face).toHaveText("Mostly water ice.");
      await surface.getByRole("button", { name: "Got it" }).click();
      await expect(face).toHaveText("Is Saturn denser than water?");
      await page.keyboard.press("Escape");
      await expect(sheet.locator("dialog:modal")).toHaveCount(0);
      await expect(sheet.getByRole("button", { name: "Expand page" })).toBeFocused();
      await expect(face).toHaveText("Is Saturn denser than water?");
      await sheet.getByRole("button", { name: "Restart page" }).click();
      await expect(face).toHaveText("What are Saturn’s rings made of?");
    });
  });
}

for (const size of SIZES.filter((size) => size.phone || size.name === "1440"))
  for (const theme of ["dark", "light"] as const)
    test.describe(`Interactive page values ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("#3865 a budget page's switch stays on inline, expanded and after closing", async ({
        page,
      }) => {
        await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`, theme);
        const sheet = page.getByTestId("interactive-page");
        const surface = sheet.frameLocator("iframe");
        const toggle = surface.getByRole("switch", { name: BUDGET.toggle });
        await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
        await toggle.click();
        await expect(toggle).toBeChecked();
        await expect(surface.locator("#summary")).toHaveText(BUDGET.summary.on);
        await settle(page);
        await expect(page).toHaveScreenshot(`page-values-on-${theme}-${size.name}.png`);
        await sheet.getByRole("button", { name: "Expand page" }).click();
        await expect(sheet.locator("dialog:modal")).toBeVisible();
        await expect(toggle).toBeChecked();
        await expect(surface.locator("#left")).toHaveText(BUDGET.left.on);
        await settle(page);
        await expect(page).toHaveScreenshot(`page-values-expanded-${theme}-${size.name}.png`);
        await page.keyboard.press("Escape");
        await expect(sheet.locator("dialog:modal")).toHaveCount(0);
        await expect(toggle).toBeChecked();
        await expect(surface.locator("#left")).toHaveText(BUDGET.left.on);
      });
    });

for (const size of SIZES.filter((size) => size.phone || size.name === "1440"))
  for (const theme of ["dark", "light"] as const)
    test.describe(`Page edits ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("#3866 marking a page, the outline under the pointer, a note, and pins with the count and list", async ({
        page,
      }) => {
        await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`, theme);
        const sheet = page.getByTestId("interactive-page");
        const surface = sheet.frameLocator("iframe");
        await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
        await surface.getByRole("switch", { name: BUDGET.toggle }).click();
        await sheet.getByRole("button", { name: "Mark an edit" }).click();
        await expect(sheet.getByRole("status").filter({ hasText: "Pick a part" })).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-marking-${theme}-${size.name}.png`);
        await surface.locator("li").filter({ hasText: "Club funds" }).hover();
        await expect(sheet.locator(".page-mark-outline")).toHaveCount(1);
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-hover-${theme}-${size.name}.png`);
        await surface.locator("#title").click();
        const note = sheet.getByRole("textbox", { name: /^Describe the edit: / });
        await note.fill("Call it “Can we buy seedlings?”");
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-note-${theme}-${size.name}.png`);
        await sheet.getByRole("button", { name: "Add edit" }).click();
        await surface.locator("figure").filter({ hasText: "Spent" }).click();
        await note.fill("Count $25 of seedlings as an extra cost.");
        await sheet.getByRole("button", { name: "Add edit" }).click();
        await expect(sheet.getByRole("img", { name: /^Edit 2, / })).toBeVisible();
        await expect(sheet.getByRole("region", { name: "Pending edits · 2" })).toBeVisible();
        // The pointer leaves the page, and its outline goes with it.
        await page.mouse.move(0, 0);
        await expect(sheet.locator(".page-mark-outline")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-list-${theme}-${size.name}.png`);
      });
    });
