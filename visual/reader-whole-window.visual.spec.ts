import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1100")!));

const report = "disk-report.md";
const opener = (page: Page) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(report, { exact: true }) })
    .locator(".bot-file-open");
const expand = (page: Page) => page.getByRole("button", { name: "Show in the whole window" });

async function expectWholeWindow(page: Page, width: number) {
  // Let the main pane's ResizeObserver report the new layout before checking the reader.
  await settle(page);
  await expect(page.getByTestId("reading-pill")).toHaveAttribute("title", report);
  await expect(page.getByTestId("work-panel")).toHaveCSS("width", `${width}px`);
}

for (const [platform, back] of [
  ["Win32", "Alt+ArrowLeft"],
  ["MacIntel", "Meta+BracketLeft"],
] as const) {
  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`);
      await opener(page).press("Enter");
      await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-state", "content");
      await expect(page.getByTestId("work-panel")).toHaveAttribute("role", "dialog");
    });

    test("#312: at 1100px the file keeps the whole window until Escape returns it to the drawer", async ({
      page,
    }) => {
      // Hiding the 280px sidebar takes the main pane past the 960px docking threshold.
      await expect(page.locator(".main-pane")).toHaveCSS("width", "820px");
      await expand(page).click();
      await expectWholeWindow(page, 1100);

      await page.keyboard.press("Escape");
      await expect(expand(page)).toBeFocused();
      const panel = page.getByTestId("work-panel");
      await expect(panel).toHaveAttribute("role", "dialog");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
    });

    test("#312: Escape works as soon as the Work drawer comes back from whole-window reading", async ({
      page,
    }) => {
      await expand(page).press("Enter");
      await expectWholeWindow(page, 1100);
      const panel = page.getByTestId("work-panel");
      await expect(panel).not.toHaveAttribute("role", "dialog");
      // Send the next key at the first instant Work advertises its new keyboard behavior.
      await panel.evaluate((work) => {
        const observer = new MutationObserver(() => {
          if (work.getAttribute("role") !== "dialog") return;
          observer.disconnect();
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          );
        });
        observer.observe(work, { attributes: true, attributeFilter: ["role"] });
      });
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(opener(page)).toBeFocused();
    });

    test("#312: the file keeps the whole window through narrower and wider resizes until Escape", async ({
      page,
    }) => {
      const panel = page.getByTestId("work-panel");
      await page.setViewportSize({ width: 1440, height: 800 });
      await expect(panel).not.toHaveAttribute("role", "dialog");
      await expand(page).press("Enter");
      await expectWholeWindow(page, 1440);
      for (const width of [959, 960, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await expectWholeWindow(page, width);
      }

      await page.keyboard.press("Escape");
      await expect(expand(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("artifact-reader")).toHaveCount(0);
      await expect(panel).toBeVisible();
    });

    test("#312: an Escape used by the input method or held down keeps the file in place", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 800 });
      await expand(page).press("Enter");
      await expectWholeWindow(page, 1440);
      const reader = page.getByTestId("artifact-reader");
      await reader.focus();
      for (const init of [{ isComposing: true }, { repeat: true }]) {
        await reader.dispatchEvent("keydown", { key: "Escape", ...init });
        await expect(page.getByTestId("reading-pill")).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(expand(page)).toBeFocused();
      await expand(page).dispatchEvent("keydown", { key: "Escape", repeat: true });
      await expect(expand(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(reader).toHaveCount(0);
    });

    test("#312: Escape in the reading composer gives the file back to the drawer", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 900, height: 800 });
      await expand(page).press("Enter");
      await expectWholeWindow(page, 900);
      const field = page.locator(".reading-composer .composer-input");
      await field.focus();
      await field.dispatchEvent("keydown", { key: "Escape", repeat: true });
      await expect(page.getByTestId("reading-pill")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(expand(page)).toBeFocused();
      await expect(page.getByTestId("work-panel")).toHaveAttribute("role", "dialog");
      await page.keyboard.press("Escape");
      await expect(opener(page)).toBeFocused();
    });

    test("#312: Back from a file in the whole window returns to the Library in the drawer", async ({
      page,
    }) => {
      await expand(page).press("Enter");
      await expectWholeWindow(page, 1100);
      await page.getByTestId("reading-pill").press(back);
      await expect(page.getByTestId("artifact-reader")).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "Library" })).toBeVisible();
      await expect(page.getByTestId("work-panel")).toHaveAttribute("role", "dialog");
    });
  });
}
