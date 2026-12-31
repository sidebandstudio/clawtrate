// #532 in the fixture mode: a bot's settings say when the gateway doesn't give it the tool for
// starting a task (`sessions_spawn`), with the gateway's reason, and nothing else changes (F-566).
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const PANE = `gateway=on&scene=main&${OTTO_DISK}&panel=open&tab=settings`;
/** The card's one row: its name, the gateway's reason as its grey line, and its state. */
const REASON = "The gateway says: Not included in tools.allow.";
const ROW = `Tasks${REASON}Can't start`;

test.describe("whether a bot can start tasks", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-566: a card of one row, Tasks, with the gateway's reason and its state, only when it can't", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&starttasks=no`, "light");
    const tab = page.getByTestId("bot-settings");
    await expect(tab.getByTestId("start-tasks")).toHaveText(ROW);
    // The row carries the card's name, so there is no label above it (rule 14); nothing to press.
    await expect(tab.getByRole("heading", { name: "Tasks", level: 3 })).toHaveCount(0);
    await expect(tab.getByTestId("start-tasks").getByRole("button")).toHaveCount(0);
    await expect(tab.getByRole("switch", { name: /task/i })).toHaveCount(0);
    // Nothing was sent to the gateway for it. The page's own reads (the bot's voice, its job) aren't.
    const sent = await page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: { sent: { type: string }[] } }).clawtrateFixture
          .sent,
    );
    expect(
      sent.filter((command) => /tool|config|Bot(?!Voice|Instructions|Job)/.test(command.type)),
    ).toEqual([]);
  });

  test("F-566: without a reason from the gateway, none is made up", async ({ page }) => {
    await openFixture(page, `${PANE}&starttasks=noreason`, "light");
    await expect(page.getByTestId("start-tasks")).toHaveText(
      "TasksThe gateway doesn't give it the tool for that.Can't start",
    );
  });

  test("F-566: says nothing while it can, or before its tools are read", async ({ page }) => {
    for (const query of ["&starttasks=yes", ""]) {
      await openFixture(page, `${PANE}${query}`, "light");
      await expect(page.getByTestId("bot-settings")).toBeVisible();
      await expect(page.getByTestId("start-tasks")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Tasks", level: 3 })).toHaveCount(0);
    }
  });

  test("F-566: the row is reached by keyboard order, after Memory", async ({ page }) => {
    await openFixture(page, `${PANE}&starttasks=no`, "light");
    const tab = page.getByTestId("bot-settings");
    const order = await tab.evaluate((root) => {
      const memory = root.querySelector('[data-bs="memory"]')!;
      const line = root.querySelector('[data-testid="start-tasks"]')!;
      return memory.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(order).toBeTruthy();
    // Text takes no focus: from the stop before it, Tab goes to the one past it, with the line on screen.
    const past = tab.getByRole("button", { name: /^Usage/ });
    await expect(past).toBeVisible();
    await tab.getByRole("button", { name: "Routines", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(past).toBeFocused();
    await expect(tab.getByTestId("start-tasks")).toBeInViewport();
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("F-566: the can't-start-tasks row", async ({ page }) => {
        await openFixture(page, `${PANE}&starttasks=no`, theme);
        const line = page.getByTestId("start-tasks");
        await line.scrollIntoViewIfNeeded();
        await expect(line).toHaveText(ROW);
        await settle(page);
        await expect(page).toHaveScreenshot(`start-tasks-${theme}-${size.name}.png`);
      });
    });
  }
}
