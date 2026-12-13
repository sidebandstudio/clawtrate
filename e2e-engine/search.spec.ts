// The search palette on the engine (docs/design/search.md): messages come from the engine's own
// message search, files from its search of each bot's folder. The engine is one of this file's
// own, with one bot, so what is found is that bot's alone. A routine is not searched on the engine:
// the engine client answers no `searchRoutines`.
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

async function search(page: Page, text: string) {
  if (await palette(page).count()) await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+K");
  await palette(page).getByRole("combobox", { name: "Search" }).fill(text);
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
  await page.locator(".rail-top").getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "New task for Pip" }).click();
  const field = page.getByTestId("composer-input");
  await field.fill(MESSAGE);
  await field.press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);

  await search(page, STAMP);
  const user = options(page, "messages").filter({ hasText: `${MESSAGE} · User` });
  await expect(user).toHaveCount(1);
  await expect(user).toContainText(MESSAGE);
  // Files are found by name in the bot's own folder.
  await search(page, "SOUL");
  await expect(options(page, "files").filter({ hasText: "SOUL.md" })).toHaveAccessibleName(
    "File SOUL.md, Pip",
  );
});

test("F-033: a message from the engine's search opens in its conversation, scrolled into view and ringed", async ({
  page,
}) => {
  // Opened from the bot's main conversation, not the task the message is in.
  await openPip(page);
  await expect(page.getByTestId("transcript").getByText(MESSAGE)).toHaveCount(0);
  await search(page, STAMP);
  await options(page, "messages")
    .filter({ hasText: `${MESSAGE} · User` })
    .click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator(".title-pill-task")).toHaveText(MESSAGE);
  const unit = page.locator(".transcript .msg-unit").filter({ hasText: MESSAGE });
  await expect(unit).toBeInViewport();
  await expect(unit.locator(".bubble")).toHaveClass(/search-hit/);
  await expect(page.locator(".turn[data-search-focus]")).toBeFocused();
});
