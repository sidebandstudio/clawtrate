import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const scene = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;
async function openGallery(page: Page) {
  await openFixture(page, scene);
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  const header = page.locator(".td-header");
  await expect(header.locator("canvas.ap-print")).toHaveAttribute("data-scene", "harbor");
  return header;
}

for (const size of SIZES.filter((s) => s.name === "1440" || s.name === "phone")) {
  test.describe(`Gallery artwork at ${size.name}`, () => {
    test.use(contextFor(size));
    test("a single card shows the selected scene, its four colours and the system's separate choices", async ({
      page,
    }) => {
      const header = await openGallery(page);
      await expect(header.locator("strong")).toHaveCSS("font-weight", "600");
      for (const [name, subject] of [
        ["Sundown", "cape"],
        ["Downtown", "city"],
      ] as const) {
        const button = page.getByRole("button", { name: `Use ${name}`, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expect(button.locator("canvas")).toHaveAttribute("data-scene", subject);
      }
      const ocean = page.getByRole("button", { name: "Use Ocean", exact: true });
      const prompt = page.getByRole("textbox", { name: "Describe a theme" });
      await prompt.fill("save this draft");
      await ocean.scrollIntoViewIfNeeded();
      await expect(ocean.locator("canvas")).toHaveAttribute("data-scene", "alpine");
      await expect(ocean.locator(".ap-inks i")).toHaveCount(4);
      await ocean.click();
      await expect(ocean).toHaveAttribute("aria-pressed", "true");
      await expect(ocean.locator(".ap-tick")).toBeVisible();
      await expect(header.locator("canvas.ap-print")).toHaveAttribute("data-scene", "alpine");
      await expect(header.locator("strong")).toHaveText("Ocean");
      await expect(page.getByRole("button", { name: "Refine", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(prompt).toHaveValue("");
      await page.getByRole("button", { name: "New", exact: true }).click();
      await expect(prompt).toHaveValue("save this draft");
      await ocean.click();
      const modes = page.getByRole("radiogroup", { name: "Appearance" });
      await modes.getByRole("radio", { name: "Light" }).click();
      await expect(header.locator("canvas.ap-print")).toHaveAttribute("data-mode", "light");
      await ocean.scrollIntoViewIfNeeded();
      await expect(ocean.locator("canvas")).toHaveAttribute("data-mode", "light");
      await modes.getByRole("radio", { name: "System" }).click();
      await page.getByRole("button", { name: "Options for Iris" }).click();
      await page.getByRole("menuitemradio", { name: "Use for light mode" }).click();
      await expect(ocean.getByRole("img", { name: "Used in dark mode" })).toBeVisible();
      await expect(
        page
          .getByRole("button", { name: "Use Iris", exact: true })
          .getByRole("img", { name: "Used in light mode" }),
      ).toBeVisible();
      await page.emulateMedia({ colorScheme: "light" });
      await expect(header.locator("canvas.ap-print")).toHaveAttribute("data-scene", "night");
      await ocean.click();
      await expect(page.locator(".ap-pair")).toHaveCount(0);
    });

    test("a local picture opens at full size and closes back to Studio by Escape, backdrop or Close", async ({
      page,
    }) => {
      const header = await openGallery(page);
      const choose = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Attach image" }).click();
      await (await choose).setFiles("assets/brand/logo.png");
      await page.getByRole("button", { name: "Set wallpaper locally" }).click();
      const card = page.getByRole("button", { name: "Use My wallpaper", exact: true });
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
      expect(
        await card.locator("img").evaluate(async (img: HTMLImageElement) => {
          await img.decode();
          return Math.max(img.naturalWidth, img.naturalHeight);
        }),
      ).toBeLessThanOrEqual(256);
      const enlarge = header.getByRole("button", { name: "View full artwork" });
      await expect(header.locator("img.ap-print")).toHaveCSS("object-fit", "cover");
      await expect(header.locator("img.ap-print")).toHaveCSS("object-position", "50% 2%");
      const dialog = page.getByRole("dialog", { name: "My wallpaper artwork" });
      for (const close of ["Escape", "backdrop", "Close"]) {
        await enlarge.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole("img", { name: "My wallpaper artwork" })).toHaveAttribute(
          "src",
          (await header.locator("img.ap-print").getAttribute("src"))!,
        );
        if (close === "Escape") await page.keyboard.press("Escape");
        else if (close === "backdrop") await page.mouse.click(2, 2);
        else await dialog.getByRole("button", { name: "Close artwork" }).click();
        await expect(dialog).toBeHidden();
        await expect(header).toBeVisible();
      }
      await page.getByRole("button", { name: "New", exact: true }).click();
      await expect(header.locator(".td-still")).toHaveCount(1);
      await expect(enlarge).toHaveCount(0);
      await card.click();
      await expect(enlarge).toBeVisible();
    });
  });
}

test("replay runs only while seen and stops on demand, a new selection or reduced motion", async ({
  page,
}) => {
  const header = await openGallery(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  const play = header.getByRole("button", { name: "Play animation" });
  const stop = header.getByRole("button", { name: "Stop animation" });
  const light = header.locator("canvas.td-moving");
  await play.click();
  await expect(light).toHaveAttribute("data-frames", "running");
  await expect(header).toHaveAttribute("data-phase", "rest");
  for (const hidden of [true, false]) {
    await page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await expect(light).toHaveAttribute("data-frames", hidden ? "paused" : "running");
  }
  await stop.click();
  await expect(light).toHaveCount(0);
  await play.click();
  await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await expect(light).toHaveCount(0);
  await play.click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(light).toHaveCount(0);
  await expect(play).toHaveCount(0);
  await expect(stop).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await play.click();
  await expect(light).toHaveAttribute("data-frames", "running");
  // One drawn frame per step, below the 80 ms cap even on a heavily throttled CPU.
  for (let frame = 0; frame < 55 && (await light.count()); frame++)
    await page.clock.fastForward(72);
  expect(await light.count()).toBe(0);
  await expect(play).toBeVisible();
});
