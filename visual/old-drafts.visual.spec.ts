// Drafts an older build kept on This Mac's own engine, under the engine's address of each launch
// (#2608), in the fixture mode: none is shown in the composer; one quiet line above it says they
// are there and opens to each copy's words and linked tasks; Use adds that copy to the draft and
// sends nothing, the other staying listed; Discard removes only its copy. The rules of which copies
// are listed are in packages/ui/test/legacy-drafts.test.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const OLD = (port: number) => `ws://127.0.0.1:${port}/ws|${TASK}`;

/** Otto's disk chat on This Mac's engine, holding two old copies, each linking another task. */
async function withTwoCopies(page: Page): Promise<string[]> {
  await openFixture(page, OPEN);
  const titles = await page.evaluate(
    ({ task, first, second }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const others = clawtrateFixture.getState().tasksByBot.otto!.filter((t) => t.key !== task);
      localStorage.setItem(`clawtrate.draft.${first}`, "Check the backup drive before Friday");
      localStorage.setItem(`clawtrate.draft-tasks.${first}`, JSON.stringify([others[0]!.key]));
      localStorage.setItem(
        `clawtrate.draft.${second}`,
        "Move the old logs to the archive disk, then tell me how much space is left",
      );
      localStorage.setItem(`clawtrate.draft-tasks.${second}`, JSON.stringify([others[1]!.key]));
      return [others[0]!.title, others[1]!.title];
    },
    { task: TASK, first: OLD(4790), second: OLD(51234) },
  );
  await openFixture(page, OPEN);
  await onEngine(page);
  return titles;
}

const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
      .map((each) => each.type)
      .filter((type) => /send|steer|queue/i.test(type)),
  );

test.describe("drafts from before the update", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

  test("F-722: two old copies are listed, never shown; Use takes one and sends nothing, Discard removes only its own", async ({
    page,
  }) => {
    const [firstTask, secondTask] = await withTwoCopies(page);
    const field = page.getByTestId("composer-input");
    const chips = page.locator(".composer").getByTestId("thread-chip");
    await expect(field).toHaveValue("");
    await expect(chips).toHaveCount(0);

    const line = page.getByTestId("old-drafts");
    const toggle = line.getByRole("button", { name: "2 drafts from before the update" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(line.getByTestId("old-draft")).toHaveCount(0);
    await toggle.click();
    const copies = line.getByTestId("old-draft");
    await expect(copies).toHaveCount(2);
    await expect(copies.nth(0)).toContainText("Check the backup drive before Friday");
    await expect(copies.nth(0).locator(".thread-link")).toHaveText(firstTask!);
    await expect(copies.nth(1)).toContainText("Move the old logs to the archive disk");
    await expect(copies.nth(1).locator(".thread-link")).toHaveText(secondTask!);
    await expect(field).toHaveValue("");

    await copies.nth(0).getByRole("button", { name: "Use" }).click();
    await expect(field).toHaveValue("Check the backup drive before Friday");
    await expect(field).toBeFocused();
    await expect(chips).toHaveCount(1);
    await expect(chips).toContainText(firstTask!);
    expect(await sent(page)).toEqual([]);
    await expect(
      line.getByRole("button", { name: "A draft from before the update" }),
    ).toBeVisible();
    await expect(copies).toHaveCount(1);
    await expect(copies).toContainText("Move the old logs to the archive disk");

    await copies.getByRole("button", { name: "Discard" }).click();
    await expect(line).toHaveCount(0);
    await expect(field).toHaveValue("Check the backup drive before Friday");
    await expect(chips).toHaveCount(1);
    expect(await sent(page)).toEqual([]);

    // Away and back: the taken copy is the draft now, and nothing old is listed again.
    await openFixture(page, OPEN);
    await onEngine(page);
    await expect(field).toHaveValue("Check the backup drive before Friday");
    await expect(page.getByTestId("old-drafts")).toHaveCount(0);
  });
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`drafts from before the update at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-722: the line above the composer matches its baseline", async ({ page }) => {
      await withTwoCopies(page);
      await expect(page.getByTestId("old-drafts")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`old-drafts-line-dark-${size.name}.png`);
    });

    test("F-722: the opened list matches its baseline", async ({ page }) => {
      await withTwoCopies(page);
      await page.getByRole("button", { name: "2 drafts from before the update" }).click();
      await expect(page.getByTestId("old-draft")).toHaveCount(2);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`old-drafts-list-dark-${size.name}.png`);
    });
  });
}
