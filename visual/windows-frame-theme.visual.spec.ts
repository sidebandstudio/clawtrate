// The Windows fixture supplies the space left by the native caption buttons in CSS pixels.
// Change it on the same draft, including while the editor is minimized.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const DESKTOP = SIZES.find((size) => size.name === "1440")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&updates=ready&buildTrack=nightly`;

test.use(contextFor(DESKTOP));

async function changeZoom(page: Page, zoom: number, left: boolean) {
  await page.setViewportSize({ width: DESKTOP.width / zoom, height: DESKTOP.height / zoom });
  // The overlay geometry can arrive after the resize.
  await settle(page);
  await page.evaluate(
    ({ zoom, left }) => {
      const style = document.documentElement.style;
      style.setProperty("--titlebar-area-x", `${left ? 137 / zoom : 0}px`);
      style.setProperty("--titlebar-area-width", `calc(100vw - ${137 / zoom}px)`);
      style.setProperty("--titlebar-area-height", `${40 / zoom}px`);
    },
    { zoom, left },
  );
}

for (const side of ["right", "left"])
  test(`#312: a long theme pill stays clickable at each zoom with Windows controls on the ${side}`, async ({
    page,
  }) => {
    await openFixture(page, `${SCENE}&host=windows&caption=${side}`);
    const row = page.getByTestId("titlebar");
    const panel = page.getByTestId("theme-panel");
    const pill = page.getByTestId("theme-panel-pill");
    const name = panel.getByRole("textbox", { name: "Theme name" });
    const draft = "W".repeat(48);
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await name.fill(draft);

    for (const zoom of [1, 0.75, 2]) {
      await panel.getByRole("button", { name: "Minimize" }).click();
      await expect(panel).toBeHidden();
      await expect(pill).toBeFocused();
      await changeZoom(page, zoom, side === "left");
      await expect(row).toHaveCSS("-webkit-app-region", "drag");
      await expect(pill).toHaveCSS("-webkit-app-region", "no-drag");

      for (const full of [true, false]) {
        await page.evaluate(
          (full) =>
            (window as unknown as { windowFullScreen(full: boolean): void }).windowFullScreen(full),
          full,
        );
        const button = (await pill.boundingBox())!;
        const update = (await row.locator(".update-button").boundingBox())!;
        const caption = full || side === "left" ? 0 : 137 / zoom;
        // The 4 px focus ring fits inside the free part of the row, clear of Update too.
        expect(button.x).toBeGreaterThanOrEqual(update.x + update.width + 4);
        expect(button.x + button.width).toBeCloseTo(DESKTOP.width / zoom - caption - 16, 1);
        expect(button.y).toBeGreaterThanOrEqual(4);
        expect(button.y + button.height + 4).toBeLessThanOrEqual((await row.boundingBox())!.height);
        expect(
          await pill.evaluate((button) => {
            const box = button.getBoundingClientRect();
            for (let x = box.left + 1; x < box.right - 1; x++)
              if (!button.contains(document.elementFromPoint(x, box.top + box.height / 2)))
                return false;
            return true;
          }),
        ).toBe(true);
      }

      // A press just inside the end nearest the caption buttons restores the same draft.
      const box = (await pill.boundingBox())!;
      await pill.click({ position: { x: side === "left" ? 2 : box.width - 2, y: box.height / 2 } });
      await expect(pill).toBeHidden();
      await expect(name).toHaveValue(draft);
      const editor = (await panel.boundingBox())!;
      expect(editor.y).toBeGreaterThanOrEqual((await row.boundingBox())!.height + 8);
      expect(editor.y + editor.height).toBeLessThanOrEqual(DESKTOP.height / zoom - 16);
    }
  });

for (const zoom of [0.75, 2])
  test(`#312: the Windows theme pill and composer keep focus across the sheet breakpoint at ${zoom * 100}%`, async ({
    page,
  }) => {
    const height = 560;
    await page.setViewportSize({ width: 688, height });
    await openFixture(page, `${SCENE}&host=windows&access=admin&engine=on&zoom=${zoom}`);
    const panel = page.getByTestId("theme-panel");
    const name = panel.getByRole("textbox", { name: "Theme name" });
    const pill = page.getByRole("button", {
      name: "Show Customize a copy: Night sky",
      exact: true,
    });
    const composer = page.getByTestId("composer-input");
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await name.fill("Night sky");
    await panel.getByRole("button", { name: "Minimize" }).press("Enter");
    await expect(panel).toBeHidden();
    await expect(panel).toHaveJSProperty("inert", true);
    await expect(page.getByRole("dialog", { name: "Customize a copy" })).toHaveCount(0);

    for (const focused of [pill, composer]) {
      if (focused === composer) await composer.fill("Keep typing");
      await expect(focused).toBeFocused();
      for (const width of [687, 688]) {
        await page.setViewportSize({ width, height });
        await expect(pill).toHaveCSS("position", width === 687 ? "fixed" : "static");
        await settle(page);
        await expect(pill).toBeInViewport({ ratio: 1 });
        if (focused === composer) await pill.click({ trial: true });
        await expect(focused).toBeFocused();
        if (focused === pill) await expect(pill).toHaveCSS("outline-style", "solid");
        const box = (await pill.boundingBox())!;
        if (width === 687) {
          const bar = (await page.locator(".conversation .composer").boundingBox())!;
          expect(box.x + box.width / 2).toBeCloseTo(width / 2);
          expect(Math.abs(bar.y - box.y - box.height - 8)).toBeLessThanOrEqual(0.5);
        } else {
          const row = (await page.getByTestId("titlebar").boundingBox())!;
          expect(box.y + box.height + 4).toBeLessThanOrEqual(row.height);
        }
      }
    }

    await pill.press("Enter");
    await expect(page.getByRole("dialog", { name: "Customize a copy" })).toBeVisible();
    await expect(name).toHaveValue("Night sky");
    await expect(composer).toHaveValue("Keep typing");
  });

for (const host of ["mac", "web"])
  test(`#312: the ${host} theme pill keeps its place at the window edge`, async ({ page }) => {
    await openFixture(page, `${SCENE}&host=${host}`);
    await page.keyboard.press("ControlOrMeta+Shift+E");
    const panel = page.getByTestId("theme-panel");
    await panel.getByRole("button", { name: "Minimize" }).click();
    await expect(panel).toBeHidden();
    const pill = page.getByTestId("theme-panel-pill");
    const box = (await pill.boundingBox())!;
    expect(box.x + box.width).toBe(DESKTOP.width - 16);
    expect(box.y).toBe(6);
    await pill.click();
    await expect(pill).toBeHidden();
    expect((await panel.boundingBox())!.y).toBe(48);
  });
