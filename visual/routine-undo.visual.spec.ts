// Undo for routines, in the fixture on the engine: a pause, a resume and a delete are each said in
// the Routines view's notice with Undo, as Settle is, and Undo puts the routine back as it was. A
// delete offers Undo only where the engine keeps the routine (`delete=keep`); an engine that
// turns out not to know how to put it back says so. The fixture's routines are made up
// (apps/desktop/src/fixture/routines.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

const ADMIN = "scene=main&routines=on&access=admin";
const view = (page: Page) => page.getByTestId("routines-view");
const notice = (page: Page) => view(page).getByTestId("rail-notice");
const row = (page: Page, name: string) =>
  view(page).getByTestId("routine-row").filter({ hasText: name });
const announcer = (page: Page) => page.getByTestId("b-announcer");

async function open(page: Page, query: string, theme: "dark" | "light" = "dark") {
  await openFixture(page, `${ADMIN}${query}`, theme);
  await onEngine(page);
  // In one pane the rail is its own screen: back to it from the open conversation.
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

/** Delete a routine from its row's menu, confirmed. */
async function remove(page: Page, name: string) {
  await row(page, name).locator(".r-row-main").click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
  await page
    .getByTestId("routine-delete")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
}

async function shot(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
}

for (const [size, theme] of [
  [SIZES.find(({ name }) => name === "1440")!, "dark"],
  [SIZES.find(({ name }) => name === "1440")!, "light"],
  [SIZES.find(({ name }) => name === "phone")!, "dark"],
] as const) {
  test.describe(`Undo for routines at ${size.name} in ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("a pause, a resume and a delete each say so with Undo, which puts the routine back as it was", async ({
      page,
    }) => {
      await open(page, "&delete=keep", theme);
      const toggle = row(page, "Morning digest").getByRole("switch");
      // Paused: said, with Undo; Undo resumes it.
      await toggle.click();
      await expect(notice(page)).toContainText("Paused “Morning digest”");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await shot(page, `routine-undo-paused-${theme}-${size.name}.png`);
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(announcer(page)).toHaveText("Put back “Morning digest”");
      await expect(notice(page)).toHaveCount(0);
      // Resumed: said, with Undo; Undo pauses it again.
      await row(page, "Inbox tidy-up").getByRole("switch").click();
      await expect(notice(page)).toContainText("Resumed “Inbox tidy-up”");
      await shot(page, `routine-undo-resumed-${theme}-${size.name}.png`);
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await expect(row(page, "Inbox tidy-up").getByRole("switch")).toHaveAttribute(
        "aria-checked",
        "false",
      );
      // Deleted: gone from the list, said with Undo; Undo puts it back where it was.
      await remove(page, "Plan the week");
      await expect(row(page, "Plan the week")).toHaveCount(0);
      await expect(notice(page)).toContainText("Deleted “Plan the week”");
      await shot(page, `routine-undo-deleted-${theme}-${size.name}.png`);
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await expect(row(page, "Plan the week")).toHaveCount(1);
      await expect(announcer(page)).toHaveText("Put back “Plan the week”");
    });
  });
}

test.describe("Undo for routines, where it can't put back", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("a delete on an engine that keeps nothing offers no Undo, and says it was deleted", async ({
    page,
  }) => {
    await open(page, "");
    await remove(page, "Plan the week");
    await expect(row(page, "Plan the week")).toHaveCount(0);
    await expect(announcer(page)).toHaveText("Deleted Plan the week");
    await expect(notice(page)).toHaveCount(0);
  });

  test("an engine that turns out not to know how says it can't bring it back; one purged meanwhile, that it's gone", async ({
    page,
  }) => {
    await open(page, "&delete=keep&restore=unknown");
    await remove(page, "Plan the week");
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await expect(notice(page)).toHaveText(/^This engine can't bring it back\./);
    await expect(row(page, "Plan the week")).toHaveCount(0);
    await open(page, "&delete=keep&restore=gone");
    await remove(page, "Plan the week");
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await expect(notice(page)).toHaveText(
      /^Couldn't put back “Plan the week”: it's gone for good\./,
    );
  });

  test("the notice stays in view at the top of the list when the row is further down", async ({
    page,
  }) => {
    await open(page, "&delete=keep");
    await row(page, "Inbox tidy-up").getByRole("switch").click();
    await expect(notice(page)).toContainText("Resumed “Inbox tidy-up”");
    await expect(notice(page)).toBeInViewport();
    const box = (await notice(page).boundingBox())!;
    const pane = (await view(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(pane.y);
    expect(box.y).toBeLessThan(pane.y + 120);
  });
});
