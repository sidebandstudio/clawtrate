// A choice that opens the app's own menu, for the end-to-end and the visual tests.
import { expect, type Locator } from "@playwright/test";

/** Opens the choice `field` and presses the row named `name`. */
export async function pickFrom(field: Locator, name: string): Promise<void> {
  await field.click();
  const menu = field.page().getByRole("menu");
  await menu.getByRole("menuitemradio", { name, exact: true }).click();
  await expect(menu).toHaveCount(0);
}
