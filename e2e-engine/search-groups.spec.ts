// The search palette's groups on the engine (#2523): a search finishes with its message and file
// results and no routines error, and finds a routine by its name (#9333). Two bots, each with a file
// the search finds; a task of one holds the message.
import { expect, test } from "@playwright/test";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { botsRoot } from "./bot-folder.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { schedule, seedBot, seedRoutine } from "./seed.ts";

// A host and engine of its own: its two bots are the only ones its search covers.
let record: ReturnType<typeof engineRecord>;
let host: { child: ChildProcess; url: string };

test.beforeAll(async () => {
  record = engineRecord(randomBytes(4).toString("hex"));
  host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
});

test.afterAll(async () => {
  if (host && host.child.exitCode === null)
    await new Promise<void>((ended) => {
      host.child.once("exit", () => ended());
      host.child.kill("SIGTERM");
    });
  if (record) cleanUpEngine(record);
});
/** A word only this run's message and files hold. */
const STAMP = `sorrel${randomBytes(3).toString("hex")}`;
const MESSAGE = `Note the ${STAMP} by the gate`;

test("F-033: a search on the engine finishes with message and file results and no routines error", async ({
  page,
}) => {
  for (const name of ["Sorrel", "Thyme"]) {
    const botId = await seedBot(host.url, name);
    writeFileSync(
      join(botsRoot(record.run), botId, `${STAMP}-${name.toLowerCase()}.txt`),
      "Beds.\n",
    );
  }
  await page.goto(host.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Sorrel(,|$)/ })
    .click();
  // The bot's own screen shows only once its transcript has loaded.
  await expect(
    page
      .getByTestId("transcript")
      .getByRole("heading", { level: 2, name: /^(Send a message to start|Nothing here yet)$/ }),
  ).toBeVisible();
  // A task of its own, named by its first message, whose words the engine then finds.
  await page.getByRole("button", { name: "New task with Sorrel", exact: true }).click();
  await expect(
    page
      .getByRole("list", { name: "Sorrel's tasks" })
      .locator('[data-testid="task"][aria-current="true"]'),
  ).toHaveCount(1);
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
  await expect(field).toHaveAttribute(
    "placeholder",
    "Search bots, apps, tasks, messages, files, links, routines and settings",
  );
});

test("#9333: a routine is found by its name, and opens", async ({ page }) => {
  const botId = await seedBot(host.url, "Basil");
  await seedRoutine(host.url, {
    botId,
    name: "Morning tidings",
    schedule: schedule({ kind: "cron", expr: "0 8 * * *", tz: "UTC" }),
  });
  await page.goto(host.url);
  await expect(page.getByTestId("bot-list")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByTestId("search-palette");
  await palette.getByRole("combobox", { name: "Search" }).fill("tidings");
  const found = palette.getByTestId("search-group-routines").getByRole("option");
  await expect(found).toHaveAccessibleName("Routine Morning tidings, Basil, on. Opens routine.");
  await found.click();
  await expect(palette).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Morning tidings" })).toBeVisible();
});
