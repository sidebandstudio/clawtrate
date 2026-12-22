// A task found in Search dragged onto the open chat's composer, with the browser's own drag: the
// sidebar lists only the open bot's tasks, so another bot's task is dragged from its Search result.
import { expect, type Locator, type Page } from "@playwright/test";

const centre = async (target: Locator) => {
  const at = (await target.boundingBox())!;
  return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
};

/** Find the task titled `title` in Search, drag its result onto the composer and let go there. */
export async function dragFromSearch(page: Page, title: string): Promise<void> {
  await page.getByTestId("composer-input").click();
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByTestId("search-palette");
  await palette.getByRole("combobox", { name: "Search" }).fill(title);
  const row = palette.locator('[data-kind="task"]').filter({ hasText: title });
  const from = await centre(row);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Far enough for the drag to start: Search steps out of the way.
  await page.mouse.move(from.x + 12, from.y + 12, { steps: 3 });
  await expect(palette).toHaveAttribute("data-aside", "");
  const box = page.locator(".composer-box");
  const to = await centre(box);
  // The browser enters the composer on one move and drags over it on the next.
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.move(to.x + 4, to.y, { steps: 2 });
  await expect(box).toHaveAttribute("data-drop", "thread");
  await page.mouse.up();
  await expect(palette).toHaveCount(0);
}
