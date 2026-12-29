// A morning brief from Routines (#6762): the form its template fills, with and without the person's
// calendar, and the way from the form to giving the bot the calendar and back. The accounts are the
// fixture's stand-ins (apps/desktop/src/fixture/connections.ts); no real one is read.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, pictureOnly, settle, SIZES, THEMES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const NONE = "Your calendar isn't included. Add calendar";
const ADMIN = "scene=main&routines=on&access=admin&engine=on&panel=closed";
const editor = (page: Page) => page.getByTestId("routine-editor");
const calendar = (page: Page) => editor(page).getByTestId("routine-calendar");

/** The template's form, for Pip. */
async function brief(page: Page, theme: "dark" | "light", phone: boolean, more: string) {
  await openFixture(page, `${ADMIN}${more}`, theme);
  if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await page.getByRole("button", { name: "Use the Morning brief template" }).click();
  await expect(editor(page).getByLabel("Routine name")).toHaveValue("Morning brief");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  const phone = size.phone === true;
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#6762: Choose a subscription replaces the next run and opens Runs on", async ({
        page,
      }) => {
        await brief(page, theme, phone, "&connections=none");
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) => ({ ...bot, needsSubscription: true as const })),
          }));
        });
        const preview = editor(page).getByTestId("preview");
        await expect(preview).toHaveText("Can't run yet. Choose a subscription");
        await expect(editor(page).getByTestId("routine-summary")).toHaveCount(0);
        await preview.scrollIntoViewIfNeeded();
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`brief-subscription-${theme}-${size.name}.png`);
        await preview.getByRole("button", { name: "Choose a subscription" }).click();
        await expect(editor(page)).toHaveCount(0);
        await expect(page.getByTestId("runs-on")).toBeVisible();
      });

      test("#6762: Morning brief adds the calendar through the access review and keeps what was typed", async ({
        page,
      }) => {
        const shot = async (name: string) => {
          await settle(page);
          await pictureOnly(page).toHaveScreenshot(`brief-${name}-${theme}-${size.name}.png`);
        };
        await brief(page, theme, phone, "&connections=on&google=mail,calendar");
        const words = editor(page).getByLabel("Instructions");
        await editor(page).getByLabel("Routine name").fill("My mornings");
        await expect(calendar(page)).toContainText(NONE);
        await expect(words).not.toHaveValue(/calendar/);
        await shot("without-calendar");

        // Closing the review leads back too, with nothing given.
        const review = page.getByTestId("connections-task");
        await calendar(page).getByRole("button", { name: "Add calendar" }).click();
        await expect(review).toBeVisible();
        await expect(editor(page)).toBeHidden();
        await expect(review).toContainText(/ · desk@/);
        await shot("review");
        await review.getByRole("button", { name: "Close" }).click();
        await expect(editor(page)).toBeVisible();
        await expect(editor(page).getByLabel("Routine name")).toHaveValue("My mornings");
        await expect(calendar(page)).toContainText(NONE);

        await calendar(page).getByRole("button", { name: "Add calendar" }).click();
        await review.getByRole("button", { name: "Allow access" }).click();
        await expect(editor(page)).toBeVisible();
        await expect(editor(page).getByLabel("Routine name")).toHaveValue("My mornings");
        await expect(words).toHaveValue(/^Read today's calendar/);
        await expect(calendar(page)).toHaveText("Your calendar is included now.");
        await shot("with-calendar");

        await editor(page).getByRole("button", { name: "Create routine" }).click();
        await expect(
          page.getByTestId("routines-view").getByRole("heading", { name: "My mornings" }),
        ).toBeVisible();
      });
    });
}

test.describe("phone", () => {
  test.use(
    contextFor(
      SIZES.find(({ phone }) => phone)!,
      "dark",
    ),
  );

  test("#6762: with no account the calendar is chosen as Google is connected, and a dismissed offer stays away", async ({
    page,
  }) => {
    await brief(page, "dark", true, "&connections=none&google=mail,calendar");
    await calendar(page).getByRole("button", { name: "Add calendar" }).click();
    const card = page.getByTestId("connections-sign-in");
    await expect(card.getByRole("checkbox", { name: "Calendar" })).toBeChecked();
    await expect(card.getByRole("checkbox", { name: "Gmail" })).not.toBeChecked();
    await card.getByRole("button", { name: "Close" }).click();
    await expect(editor(page)).toBeVisible();

    await calendar(page).getByRole("button", { name: "Don't offer the calendar again" }).click();
    await expect(calendar(page)).toHaveCount(0);
    await editor(page).getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Use the Morning brief template" }).click();
    await expect(editor(page)).toBeVisible();
    await expect(calendar(page)).toHaveCount(0);
  });
});
