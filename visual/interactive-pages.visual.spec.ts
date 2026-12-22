import { type Locator, test } from "@playwright/test";
import { BUDGET, REVISED_BUDGET } from "../tools/budget-page.ts";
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
      test("#3866 marking a page, the outline under the pointer, a note, pins with the count and list, and Apply until the revision is in place", async ({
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
        await sheet.getByRole("button", { name: "Apply 2 edits" }).click();
        // The pointer leaves, so no message's hover tools sit over what follows.
        await page.mouse.move(0, 0);
        const status = sheet
          .getByRole("status")
          .filter({ hasText: "Applying 2 edits to this page…" });
        await expect(status).toBeVisible();
        await expect(sheet.getByRole("button", { name: /^Remove edit/ })).toHaveCount(0);
        await expect(surface.locator("#title")).toHaveText(BUDGET.title);
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-working-${theme}-${size.name}.png`);
        const sent = page
          .getByTestId("transcript")
          .locator(".bubble")
          .filter({ hasText: "Revise “" });
        await sent.scrollIntoViewIfNeeded();
        await expect(sent.locator("p")).toHaveText([
          `Revise “${BUDGET.title}” with these 2 edits:`,
        ]);
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-sent-${theme}-${size.name}.png`);
        await page.evaluate(() =>
          (
            window as unknown as { clawtrateBudgetEdits: (answer: string) => void }
          ).clawtrateBudgetEdits("revised"),
        );
        await sheet.scrollIntoViewIfNeeded();
        await expect(surface.locator("#title")).toHaveText(REVISED_BUDGET.title);
        await expect(surface.getByRole("switch", { name: BUDGET.toggle })).toBeChecked();
        await expect(surface.locator("#left")).toHaveText(REVISED_BUDGET.left.on);
        await expect(
          sheet.getByRole("status").filter({ hasText: "2 edits applied." }),
        ).toBeVisible();
        await expect(page.getByText(`Revised “${BUDGET.title}” in place.`)).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-revised-${theme}-${size.name}.png`);
      });

      test("#3866 a page holding 12 edits says so, and a pick there opens nothing", async ({
        page,
      }) => {
        await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`, theme);
        const sheet = page.getByTestId("interactive-page");
        const surface = sheet.frameLocator("iframe");
        await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
        await sheet.getByRole("button", { name: "Mark an edit" }).click();
        const note = sheet.getByRole("textbox", { name: /^Describe the edit: / });
        const parts = [
          surface.locator("#title"),
          surface.locator("figure").filter({ hasText: "Spent" }),
          surface.locator("li").filter({ hasText: "Club funds" }),
        ];
        for (let n = 0; n < 12; n++) {
          await parts[n % 3]!.click();
          await note.fill(`Shorter words here, ${n + 1}.`);
          await sheet.getByRole("button", { name: "Add edit" }).click();
        }
        await parts[0]!.click();
        const full = sheet.getByRole("region", { name: "Pending edits · 12" }).getByRole("status");
        await expect(full).toBeVisible();
        await expect(note).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect(sheet.locator(".page-mark-outline")).toHaveCount(0);
        await full.scrollIntoViewIfNeeded();
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-full-${theme}-${size.name}.png`);
      });

      test("#3866 no revised page came back, and a revision that didn't start", async ({
        page,
      }) => {
        await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`, theme);
        const sheet = page.getByTestId("interactive-page");
        const surface = sheet.frameLocator("iframe");
        await expect(surface.locator("#left")).toHaveText(BUDGET.left.off);
        await surface.getByRole("switch", { name: BUDGET.toggle }).click();
        await sheet.getByRole("button", { name: "Mark an edit" }).click();
        await surface.locator("#title").click();
        await sheet.getByRole("textbox", { name: /^Describe the edit: / }).fill("Shorter, please.");
        await sheet.getByRole("button", { name: "Add edit" }).click();
        await sheet.getByRole("button", { name: "Apply 1 edit" }).click();
        await page.mouse.move(0, 0);
        await expect(
          sheet.getByRole("status").filter({ hasText: "Applying 1 edit" }),
        ).toBeVisible();
        await page.evaluate(() =>
          (
            window as unknown as { clawtrateBudgetEdits: (answer: string) => void }
          ).clawtrateBudgetEdits("no-page"),
        );
        await sheet.scrollIntoViewIfNeeded();
        const noPage = sheet
          .getByRole("status")
          .filter({ hasText: "No revised page came back. Your edits are still here." });
        await expect(noPage).toBeVisible();
        await expect(surface.getByRole("switch", { name: BUDGET.toggle })).toBeChecked();
        await expect(sheet.getByRole("region", { name: "Pending edits · 1" })).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`page-edits-no-page-${theme}-${size.name}.png`);

        await openFixture(
          page,
          `scene=page-budget-failed&${OTTO_DISK}&access=admin&panel=closed`,
          theme,
        );
        const failed = sheet.getByRole("status").filter({
          hasText: "The revised page didn't start. This is the last version that worked.",
        });
        await expect(failed).toBeVisible({ timeout: 20_000 });
        await page.mouse.move(0, 0);
        await expect(surface.locator("#title")).toHaveText(BUDGET.title);
        await expect(page.getByText(/^Revised “.*” in place\./)).toHaveCount(0);
        await settle(page);
        await expect(failed).toBeInViewport({ ratio: 1 });
        // Jump to latest, when shown, keeps clear of the status line.
        const over = async (locator: Locator) => {
          const [a, b] = [await failed.boundingBox(), await locator.boundingBox()];
          return (
            a !== null &&
            b !== null &&
            a.x < b.x + b.width &&
            b.x < a.x + a.width &&
            a.y < b.y + b.height &&
            b.y < a.y + a.height
          );
        };
        for (const floating of await page.getByRole("button", { name: /^Jump to latest/ }).all())
          expect(await over(floating)).toBe(false);
        await expect(page).toHaveScreenshot(`page-edits-failed-${theme}-${size.name}.png`);
      });
    });
