// A copy of Sundown saved before a scene's seed was kept, with only its Dark colors changed (#6614).
// Its stars and reflections stand where they did when it was saved, in both appearances.
// Pictures: the chat in light and dark at 1440 and phone width.
import { test, type Page } from "@playwright/test";
import { savedRecord } from "../packages/ui/src/appearance/theme-file.ts";
import { DEFAULT_LOOK } from "../packages/ui/src/appearance/theme-settings.ts";
import { THEMES } from "../packages/ui/src/appearance/themes.ts";
import { contextFor, expect, openFixture, OTTO_DISK, pictureOnly, SIZES } from "./fixture.ts";

const SCENE = `scene=main&${OTTO_DISK}&panel=closed&engine=on`;
const sundown = THEMES.find((theme) => theme.id === "sundown")!;
const OLDER = savedRecord({
  ...sundown,
  id: "custom-0123456789abcdef",
  name: "Sunset",
  saved: true,
  look: DEFAULT_LOOK,
  dark: { ...sundown.dark, accent: "#d94f8a" },
});
/** The seed 0.2.254 drew this copy with: its own id's. */
const KEPT = 3305809627;

/** What the chat's scene is drawn as, with `record` the theme in use. */
async function drawn(page: Page, record: object, mode: "light" | "dark") {
  await openFixture(page, SCENE, mode);
  await page.evaluate(
    ({ record, id }) => {
      localStorage.removeItem("clawtrate.theme-settings");
      localStorage.setItem("clawtrate.saved-themes", JSON.stringify([record]));
      localStorage.setItem("clawtrate.themes", JSON.stringify({ light: id, dark: id }));
      localStorage.setItem("clawtrate.extended", "on");
    },
    { record, id: OLDER.id },
  );
  await openFixture(page, SCENE, mode);
  await expect(page.locator("html")).toHaveAttribute("data-palette", OLDER.id);
  const canvas = page.locator(".chat-landscape canvas");
  await expect(canvas).toBeVisible();
  return canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL());
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const mode of ["light", "dark"] as const) {
    test.describe(`${size.name} ${mode}`, () => {
      test.use(contextFor(size, mode));
      test("#6614: an older theme changed on one side draws the scene it was saved with", async ({
        page,
      }) => {
        const before = await drawn(page, { ...OLDER, seed: KEPT }, mode);
        const now = await drawn(page, OLDER, mode);
        // Not `toBe`: a failure would print two whole pictures.
        expect(now === before).toBe(true);
        await page.mouse.move(0, 0);
        await pictureOnly(page).toHaveScreenshot(`older-theme-${mode}-${size.name}.png`);
      });
    });
  }
}
