// What the specs of a result opened from Search share: the way to one, what is marked there, and
// pictures of it, saved to the folder CLAWTRATE_SEARCH_PICTURES names, when it names one.
import { expect, type Page } from "@playwright/test";

const PICTURES = process.env.CLAWTRATE_SEARCH_PICTURES;
export const SIZES = [
  { name: "1440", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
] as const;

export const palette = (page: Page) => page.getByTestId("search-palette");
export const field = (page: Page) => palette(page).getByRole("combobox", { name: "Search" });
export const composer = (page: Page) => page.getByTestId("composer-input");
export const transcript = (page: Page) => page.getByTestId("transcript");
export const rows = (page: Page) =>
  palette(page).getByTestId("search-group-messages").getByRole("option");
export const found = (page: Page) => transcript(page).locator("[data-found]");
export const longEnds = (page: Page) =>
  transcript(page).getByText("Line 200 of the long answer, kept whole to the end.");

export async function openBot(page: Page, url: string, name: string, task?: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  if (task)
    await page
      .getByRole("list", { name: `${name}'s tasks` })
      .getByRole("button", { name: task, exact: true })
      .click();
  await expect(composer(page)).toBeVisible();
}

export async function say(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

export async function search(page: Page, text: string) {
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toBeFocused();
  await field(page).fill(text);
  // Once nothing in view is pending, the live region speaks.
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
}

/** The first result of `text` opened, and its message ringed. */
export async function land(page: Page, text: string) {
  await search(page, text);
  await rows(page).first().click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
}

/** Each marked range: its words, and the nearest element that names the place it is in. */
export const marked = (page: Page) =>
  page.evaluate(() => {
    const registry = CSS.highlights as unknown as Map<string, Set<Range>>;
    return [...(registry.get("clawtrate-found") ?? [])].map((range) => {
      const at = range.commonAncestorContainer;
      const element = at instanceof Element ? at : at.parentElement!;
      const place = element.closest("td, pre, a, .footnotes, button, sup");
      return `${place ? place.tagName.toLowerCase() : "text"}: ${range.toString()}`;
    });
  });

/** Whether the mark at `index` is in view: in the chat, and in every box that scrolls around it. */
export const inView = (page: Page, index: number) =>
  page.evaluate((nth) => {
    const registry = CSS.highlights as unknown as Map<string, Set<Range>>;
    const range = [...(registry.get("clawtrate-found") ?? [])][nth];
    if (!range) return false;
    const at = range.getBoundingClientRect();
    let box = range.startContainer.parentElement;
    for (; box; box = box.parentElement) {
      if (getComputedStyle(box).overflowX === "visible") continue;
      const view = box.getBoundingClientRect();
      if (at.left < view.left - 1 || at.right > view.right + 1) return false;
      if (at.top < view.top - 1 || at.bottom > view.bottom + 1) return false;
    }
    return true;
  }, index);

export async function picture(page: Page, name: string) {
  if (!PICTURES) return;
  for (const shade of ["dark", "light"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), shade);
    for (const { name: size, width, height } of SIZES) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime))
            .map((each) => each.finished.catch(() => undefined)),
        ),
      );
      await page.screenshot({ path: `${PICTURES}/${name}-${shade}-${size}.png` });
    }
  }
}
