// The search palette on the engine (docs/design/search.md): messages come from the engine's own
// message search, files from its search of each bot's folder. The engine is one of this file's
// own, with one bot, so what is found is that bot's alone. Not checked here: routines, which the
// engine refuses to search (#2523), and files across several bots, whose searches contend on one
// connection (#2524).
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

/** A word only this run's message holds. */
const STAMP = `heron${randomBytes(3).toString("hex")}`;
const MESSAGE = `Say hello about the ${STAMP} by the pond`;

let own: RecordingEngine;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine();
  await seedBot(own.url, "Pip");
});

test.afterAll(async () => own?.stop());

const palette = (page: Page) => page.getByTestId("search-palette");
const options = (page: Page, id: string) =>
  palette(page).getByTestId(`search-group-${id}`).getByRole("option");
/** The message's row: in its task, named by the message, from the person who sent it. */
const sent = (page: Page) =>
  options(page, "messages").and(
    page.getByRole("option", { name: new RegExp(`^Message in ${MESSAGE}, from you to Pip\\b`) }),
  );

async function search(page: Page, text: string) {
  const field = palette(page).getByRole("combobox", { name: "Search" });
  if (await palette(page).count()) {
    await field.press("Escape");
    await expect(palette(page)).toHaveCount(0);
  }
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field).toBeFocused();
  await field.fill(text);
  // Once nothing in view is pending, the live region speaks.
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
}

async function openPip(page: Page) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip\b/ })
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

test("F-033: messages and files come from the engine", async ({ page }) => {
  await openPip(page);
  // A task of its own, named by its first message, whose words the engine then finds.
  // New task is the open bot's, at the head of its tasks.
  await expect(page.getByTestId("new-task-row")).toHaveAttribute("title", /^New task for Pip /);
  await page.getByTestId("new-task-row").click();
  // Typed only once the new task is open: words typed before it opens stay with the main chat.
  await expect(
    page
      .getByRole("list", { name: "Pip's tasks" })
      .locator('[data-testid="task"][aria-current="true"]'),
  ).toHaveCount(1);
  const field = page.getByTestId("composer-input");
  await expect(field).toBeFocused();
  await field.fill(MESSAGE);
  await field.press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);

  await search(page, STAMP);
  await expect(sent(page)).toHaveCount(1);
  // Files are found by name in the bot's own folder.
  await search(page, "SOUL");
  await expect(
    options(page, "files").and(
      page.getByRole("option", { name: "File SOUL.md, Pip", exact: true }),
    ),
  ).toHaveCount(1);
});

test("F-033: a message from the engine's search opens in its conversation, scrolled into view and ringed", async ({
  page,
}) => {
  // Opened from the bot's main conversation, not the task the message is in.
  await openPip(page);
  await expect(page.getByTestId("transcript").getByText(MESSAGE)).toHaveCount(0);
  await search(page, STAMP);
  await sent(page).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator(".title-pill-task")).toHaveText(MESSAGE);
  const unit = page.locator(".transcript .msg-unit").filter({ hasText: MESSAGE });
  await expect(unit).toBeInViewport();
  await expect(unit.locator(".bubble")).toHaveClass(/search-hit/);
  await expect(page.locator(".turn[data-search-focus]")).toBeFocused();
});
