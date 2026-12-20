import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

async function readFile(page: Page, name: string) {
  await page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open")
    .press("Enter");
  await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-state", "content");
  await page.getByTestId("artifact-wide").press("Enter");
  await expect(page.getByTestId("reading-pill")).toHaveAttribute("title", name);
}

for (const [platform, modifier, command, previous, next] of [
  ["Win32", "Control", "Ctrl+", "Ctrl+Alt+Left", "Ctrl+Alt+Right"],
  ["MacIntel", "Meta", "⌘", "⌥⌘←", "⌥⌘→"],
] as const) {
  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`);
    });

    test("#312: Work shows the toggle keys when docked and Escape when it opens as a drawer", async ({
      page,
    }) => {
      const panel = page.getByTestId("work-panel");
      const close = panel.getByRole("button", { name: "Close work panel" });
      const toggle = `${modifier}+Backslash`;
      await expect(page.getByRole("button", { name: "Show work panel" })).toBeVisible();
      await page.keyboard.press(toggle);
      await expect(close).toHaveAttribute("title", `Close (${command}\\)`);
      await close.press("Escape");
      await expect(panel).toBeVisible();
      await page.keyboard.press(toggle);
      await expect(panel).toBeHidden();

      await page.setViewportSize({ width: 390, height: 844 });
      await page.keyboard.press(toggle);
      await expect(close).toHaveAttribute("title", "Close (Esc)");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
    });

    test("#312: the reading menu shows the keys that step forward and back between files", async ({
      page,
    }) => {
      await readFile(page, "disk-report.md");
      const pill = page.getByTestId("reading-pill");
      await pill.press("Enter");
      for (const [name, keys] of [
        ["Previous file", previous],
        ["Next file", next],
      ] as const) {
        const hint = page.getByRole("menuitem", { name }).locator("kbd");
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText(keys);
      }
      await page.keyboard.press("Escape");
      await expect(pill).toBeFocused();
      await page.keyboard.press(`${modifier}+Alt+ArrowRight`);
      await expect(pill).toHaveAttribute("title", "disk_sizes.py");
      await expect(page.getByRole("region", { name: "disk_sizes.py" })).toBeFocused();
      await page.keyboard.press(`${modifier}+Alt+ArrowLeft`);
      await expect(pill).toHaveAttribute("title", "disk-report.md");
    });

    test("#312: Ask about this shows the key that quotes a keyboard selection once", async ({
      page,
    }) => {
      await readFile(page, "disk-report.md");
      const body = page.getByRole("region", { name: "disk-report.md" });
      await expect(body.locator(".reader-preview")).toBeVisible();
      await body.press(`${modifier}+a`);
      const ask = page.getByTestId("ask-about-this");
      await expect(ask).toBeVisible();
      await expect(ask).toHaveAttribute("title", `Ask about this (${command}L)`);
      await page.keyboard.press(`${modifier}+l`);
      const quote = page.getByTestId("quote-chip");
      await expect(quote).toHaveCount(1);
      await expect(quote).toContainText("The volume is 82% full.");
      await expect(page.getByTestId("composer-input")).toHaveValue("");
    });

    test("#312: the PDF controls show the keys that zoom in, zoom out and fit the page", async ({
      page,
    }) => {
      await readFile(page, "reviews-draft.pdf");
      await expect(page.getByTestId("reading-count")).toHaveText("1 / 2");
      const bar = page.getByTestId("reading-bar");
      const level = bar.getByTestId("pdf-zoom-level");
      await expect(bar.getByRole("button", { name: "Zoom in" })).toHaveAttribute(
        "title",
        `Zoom in (${command}+)`,
      );
      await expect(bar.getByRole("button", { name: "Zoom out" })).toHaveAttribute(
        "title",
        platform === "Win32" ? "Zoom out (Ctrl+-)" : "Zoom out (⌘−)",
      );
      await expect(level).toHaveAttribute("title", `Fit width (${command}0)`);
      await expect(level).toHaveText("Fit");
      await page.getByTestId("pdf-scroll").press(`${modifier}+Shift+Equal`);
      await expect(level).toHaveText(/^\d+%$/);
      const percent = async () => Number.parseInt(await level.innerText(), 10);
      const larger = await percent();
      await page.keyboard.press(`${modifier}+Minus`);
      await expect.poll(percent).toBeLessThan(larger);
      await page.keyboard.press(`${modifier}+0`);
      await expect(level).toHaveText("Fit");
    });
  });
}
