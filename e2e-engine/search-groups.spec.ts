// The search palette's groups on the engine (#2523): the engine can't search routines yet, so a
// search there asks nothing of them, and finishes with its message and file results and no routines
// error. Two bots, each with a file the search finds; a task of one holds the message.
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { botsRoot } from "./bot-folder.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
/** A word only this run's message and files hold. */
const STAMP = `sorrel${randomBytes(3).toString("hex")}`;
const MESSAGE = `Note the ${STAMP} by the gate`;

test("F-033: a search on the engine finishes with message and file results and no routines error", async ({
  page,
}) => {
  for (const name of ["Sorrel", "Thyme"]) {
    const botId = await seedBot(URL, name);
    writeFileSync(join(botsRoot(), botId, `${STAMP}-${name.toLowerCase()}.txt`), "Beds.\n");
  }
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Sorrel\b/ })
    .click();
  // A task of its own, named by its first message, whose words the engine then finds.
  await page.locator(".rail-top").getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("menuitem", { name: "New task for Sorrel" }).click();
  await expect(page.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
  const composer = page.getByTestId("composer-input");
  await composer.fill(MESSAGE);
  await expect(composer).toHaveValue(MESSAGE);
  await composer.press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);

  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByTestId("search-palette");
  const field = palette.getByRole("combobox", { name: "Search" });
  await field.fill(STAMP);
  // Once nothing in view is pending, the live region speaks.
  const announcer = palette.getByTestId("search-announcer");
  await expect(announcer).not.toHaveText("");
  await expect(palette.getByText("Searching…")).toHaveCount(0);
  await expect(
    palette.getByTestId("search-group-messages").getByRole("option").filter({ hasText: MESSAGE }),
  ).not.toHaveCount(0);
  await expect(
    palette
      .getByTestId("search-group-files")
      .locator('[role="option"][data-kind="file"]')
      .filter({ hasText: STAMP })
      .first(),
  ).toBeVisible();
  await expect(palette.getByTestId("search-group-routines")).toHaveCount(0);
  await expect(palette).not.toContainText(/routines?|isn't available yet/i);
  await expect(announcer).not.toContainText(/routines?/i);
  // Its placeholder offers no routines either.
  await expect(field).toHaveAttribute(
    "placeholder",
    "Search bots, tasks, messages, files, links and settings",
  );
});
