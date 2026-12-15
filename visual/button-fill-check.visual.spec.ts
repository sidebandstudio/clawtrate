// The fixture's rule 8 check (docs/design/standard.md): a button that is not `quiet` has a fill
// that shows on its surface. Each case is a card of its own; the check compares colours as they
// land, so a fill that lets the card through is no fill.
import { expect, test, type Page } from "@playwright/test";
import { bareButtons } from "./fixture.ts";

const card = (page: Page, button: string) =>
  page.setContent(
    `<body style="margin:0;background:#fff"><div style="background:#000;padding:16px">${button}</div></body>`,
  );

test.describe("the check for a button's fill", () => {
  test("a transparent fill on a card is no fill", async ({ page }) => {
    await card(page, `<button class="button" style="background:transparent">Change</button>`);
    expect(await bareButtons(page, "case")).toEqual([
      'case: the button "Change" has no fill on its surface (rule 8).',
    ]);
  });

  test("a half-transparent fill of the card's own colour is no fill", async ({ page }) => {
    await card(
      page,
      `<button class="button" disabled style="background:rgba(0,0,0,.5)">Cancel</button>`,
    );
    expect(await bareButtons(page, "case")).toEqual([
      'case: the button "Cancel" has no fill on its surface (rule 8).',
    ]);
  });

  test("the card's own fill with a hairline passes, and a transparent line does not", async ({
    page,
  }) => {
    await card(
      page,
      `<button class="button" style="background:#000;box-shadow:inset 0 0 0 1px rgba(255,255,255,.16)">Edit</button>
       <button class="button" style="background:#000;box-shadow:inset 0 0 0 1px transparent">Change</button>`,
    );
    expect(await bareButtons(page, "case")).toEqual([
      'case: the button "Change" has no fill on its surface (rule 8).',
    ]);
  });

  test("a fill that differs from the card passes, and a quiet button is not checked", async ({
    page,
  }) => {
    await card(
      page,
      `<button class="button" style="background:rgba(255,255,255,.2)">Change</button>
       <button class="button" data-variant="quiet" style="background:transparent">Copy</button>`,
    );
    expect(await bareButtons(page, "case")).toEqual([]);
  });
});
