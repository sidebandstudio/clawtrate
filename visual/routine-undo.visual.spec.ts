// Undo for routines, in the fixture on the engine: a pause, a resume and a delete are each said in
// the Routines view's notice with Undo, as Settle is, and Undo puts the routine back as it was. On
// an engine that said it keeps a deleted routine to put back (`delete=keep`), Delete goes at once
// with Undo; on one from before, it asks first and says plainly that it was deleted. An engine that
// turns out not to know how to put it back says so. The notice stays at the top of the list as it
// scrolls, on an opaque band. The fixture's routines are made up (apps/desktop/src/fixture/routines.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

const ADMIN = "scene=main&routines=on&access=admin";
const view = (page: Page) => page.getByTestId("routines-view");
const notice = (page: Page) => view(page).getByTestId("rail-notice");
const band = (page: Page) => view(page).getByTestId("routine-notice-band");
const row = (page: Page, name: string) =>
  view(page).getByTestId("routine-row").filter({ hasText: name });
const announcer = (page: Page) => page.getByTestId("b-announcer");

async function open(
  page: Page,
  query: string,
  theme: "dark" | "light" = "dark",
) {
  await openFixture(page, `${ADMIN}${query}`, theme);
  await onEngine(page);
  // In one pane the rail is its own screen: back to it from the open conversation.
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

/** Delete a routine from its row's menu. */
async function chooseDelete(page: Page, name: string) {
  await row(page, name).locator(".r-row-main").click({ button: "right" });
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: "Delete routine" })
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

    test("a pause, a resume and a delete each say so with Undo, which puts the routine back as it was; Delete asks nothing first", async ({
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
      await expect(
        row(page, "Inbox tidy-up").getByRole("switch"),
      ).toHaveAttribute("aria-checked", "false");
      // Deleted at once, with no confirmation: gone from the list, said with Undo; Undo puts it
      // back where it was.
      await view(page).evaluate((element) => (element.scrollTop = 0));
      await chooseDelete(page, "Plan the week");
      await expect(row(page, "Plan the week")).toHaveCount(0);
      await expect(notice(page)).toContainText("Deleted “Plan the week”");
      await expect(page.getByTestId("routine-delete")).toHaveCount(0);
      await shot(page, `routine-undo-deleted-${theme}-${size.name}.png`);
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await expect(row(page, "Plan the week")).toHaveCount(1);
      await expect(announcer(page)).toHaveText("Put back “Plan the week”");
    });

    test("scrolled with a row right under the notice and another behind it, nothing shows above, beside or under the notice", async ({
      page,
    }) => {
      await open(page, "&delete=keep", theme);
      await row(page, "Inbox tidy-up").getByRole("switch").click();
      await expect(notice(page)).toContainText("Resumed “Inbox tidy-up”");
      // The gap under the notice at rest, once its rise in is finished (held at its end, not waited).
      const gapAtRest = await band(page).evaluate((element) => {
        for (const animation of element.getAnimations({ subtree: true }))
          animation.finish();
        const notice = element.firstElementChild!.getBoundingClientRect();
        return element.getBoundingClientRect().bottom - notice.bottom;
      });
      // Scrolled so one row starts right at the band's lower edge and the one before it is behind.
      await view(page).evaluate((scroller) => {
        const band = scroller.querySelector<HTMLElement>(
          '[data-testid="routine-notice-band"]',
        )!;
        const rows = [
          ...scroller.querySelectorAll<HTMLElement>(
            '[data-testid="routine-row"]',
          ),
        ];
        const under = rows[2]!;
        const offset =
          under.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top;
        scroller.scrollTop += offset - band.offsetHeight;
      });
      // The scroll has settled: the same place three frames running.
      await expect
        .poll(() =>
          view(page).evaluate(
            (scroller) =>
              new Promise<boolean>((resolve) => {
                const at = scroller.scrollTop;
                requestAnimationFrame(() =>
                  requestAnimationFrame(() =>
                    resolve(scroller.scrollTop === at),
                  ),
                );
              }),
          ),
        )
        .toBe(true);
      const seen = await view(page).evaluate((scroller) => {
        const band = scroller.querySelector<HTMLElement>(
          '[data-testid="routine-notice-band"]',
        )!;
        const notice = band.firstElementChild!.getBoundingClientRect();
        const box = band.getBoundingClientRect();
        const rows = [
          ...scroller.querySelectorAll<HTMLElement>(
            '[data-testid="routine-row"]',
          ),
        ];
        // Every point of the band, top edge to bottom, side to side, is the band's own.
        const stray: string[] = [];
        for (let y = box.top + 0.5; y < box.bottom; y += 2)
          for (let x = box.left + 1; x < box.right; x += 8) {
            const hit = document.elementFromPoint(x, y);
            if (hit !== null && !band.contains(hit))
              stray.push(`${Math.round(x)},${Math.round(y)}`);
          }
        const under = rows[2]!.getBoundingClientRect();
        const behind = rows[1]!.getBoundingClientRect();
        return {
          bandTop: box.top - scroller.getBoundingClientRect().top,
          gap: box.bottom - notice.bottom,
          stray: stray.slice(0, 5),
          underTop: under.top - box.bottom,
          behindOverlaps: behind.bottom > box.top,
        };
      });
      expect(seen.bandTop).toBeCloseTo(0, 0);
      expect(seen.gap).toBeCloseTo(gapAtRest, 0);
      expect(seen.stray).toEqual([]);
      expect(seen.underTop).toBeGreaterThanOrEqual(-0.5);
      expect(seen.behindOverlaps).toBe(true);
      await shot(page, `routine-undo-scrolled-${theme}-${size.name}.png`);
    });
  });
}

test.describe("Delete on an engine that keeps nothing, and an Undo that can't put back", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("on an engine from before, Delete asks first, as it always did, and says plainly it was deleted, with no Undo", async ({
    page,
  }) => {
    await open(page, "");
    await chooseDelete(page, "Plan the week");
    const dialog = page.getByTestId("routine-delete");
    await expect(dialog).toBeVisible();
    await expect(row(page, "Plan the week")).toHaveCount(1);
    await shot(page, "routine-undo-confirm-dark-1440.png");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row(page, "Plan the week")).toHaveCount(0);
    await expect(announcer(page)).toHaveText("Deleted Plan the week");
    await expect(notice(page)).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await shot(page, "routine-undo-plain-deleted-dark-1440.png");
  });

  test("an engine that turns out not to know how says it can't bring it back; one purged meanwhile, that it's gone", async ({
    page,
  }) => {
    await open(page, "&delete=keep&restore=unknown");
    await chooseDelete(page, "Plan the week");
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await expect(notice(page)).toHaveText(/^This engine can't bring it back\./);
    await expect(row(page, "Plan the week")).toHaveCount(0);
    await open(page, "&delete=keep&restore=gone");
    await chooseDelete(page, "Plan the week");
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await expect(notice(page)).toHaveText(
      /^Couldn't put back “Plan the week”: it's gone for good\./,
    );
  });

  test("the page's More says Delete with no “…” where it goes at once, and Delete… where it asks", async ({
    page,
  }) => {
    for (const [query, label] of [
      ["&delete=keep", "Delete"],
      ["", "Delete…"],
    ] as const) {
      await open(page, query);
      await row(page, "Plan the week").locator(".r-row-main").click();
      await page
        .getByTestId("routine-editor")
        .getByRole("button", { name: "Runs and details" })
        .click();
      await view(page).getByRole("button", { name: "More" }).click();
      await expect(
        page.getByRole("menuitem", { name: label, exact: true }),
      ).toBeVisible();
    }
  });
});

test.describe("the notice on a routine's page", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("stays under the page's header as its runs scroll", async ({ page }) => {
    await openFixture(
      page,
      "scene=main&routines=many&access=admin&delete=keep",
      "dark",
    );
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await row(page, "Morning digest").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(view(page).locator("[data-run-at]")).toHaveCount(20);
    await view(page)
      .getByRole("button", { name: "Pause", exact: true })
      .click();
    await expect(notice(page)).toContainText("Paused “Morning digest”");
    await view(page).evaluate((scroller) => (scroller.scrollTop = 500));
    await expect
      .poll(() => view(page).evaluate((scroller) => scroller.scrollTop))
      .toBeGreaterThan(80);
    await settle(page);
    const boxes = await view(page).evaluate((scroller) => ({
      head: scroller.querySelector(".r-head")!.getBoundingClientRect().bottom,
      band: scroller.querySelector(".r-notice-band")!.getBoundingClientRect()
        .top,
    }));
    expect(boxes.band).toBeGreaterThanOrEqual(boxes.head);
  });
});
