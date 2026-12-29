// Duplicate <Bot> on the engine (docs/parity.md F-048), past what hidden-controls.spec.ts checks
// (the four places and a dialog that asks only for the name): the copy the engine makes has the
// source's settings, read back from its own `bot.json`, and the source's own files as they were. A
// file the person gave the bot that can't be read stops the copy, which names it; once it is taken
// off the bot's Knowledge page, the same copy is made without it.

import { chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { botFile, botNamed, keptBot, pictureBytes } from "./bot-folder.ts";
import { startRecordingEngine } from "./recording-engine.ts";
import { PNG, seedBot, seedCommand, seedFullBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const AGENTS = "# Umber\n\nKeep the garden notes short.\n";
const JOB = "Keeps the garden notes short.";

test("F-048: the copy has the source's picture, label, model, effort and files, read back from the engine", async ({
  page,
}) => {
  const sourceId = await seedFullBot(URL, "Umber", { label: "Garden", job: JOB, agents: AGENTS });
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Umber(,|$)/ })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await pane.getByRole("button", { name: "Duplicate…", exact: true }).click();
  const dialog = page.getByTestId("duplicate-bot");
  await expect(dialog.getByTestId("copy-name")).toHaveValue("Umber copy");
  await dialog.getByTestId("copy-send").click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByTestId("bot-list").getByRole("button", { name: /^Umber copy(,|$)/ }),
  ).toHaveAttribute("aria-current", "true");

  const copyId = botNamed("Umber copy");
  expect(copyId).not.toBeNull();
  expect(copyId).not.toBe(sourceId);
  const source = keptBot(sourceId)!;
  const copy = keptBot(copyId!)!;
  expect(copy).toMatchObject({
    name: "Umber copy",
    label: "Garden",
    agent: "codex",
    model: "gpt-5",
    effort: "high",
  });
  // The picture's own bytes, in each bot's folder: the copy's file is the source's.
  const picture = pictureBytes(sourceId);
  expect(picture).toEqual(Buffer.from(PNG.split(",")[1]!, "base64"));
  expect(pictureBytes(copyId!)).toEqual(picture);
  expect(botFile(copyId!, "AGENTS.md")).toBe(AGENTS);
  expect(botFile(copyId!, "SOUL.md")).toBe(`${JOB}\n`);
  // The source is as it was.
  expect(source).toMatchObject({ name: "Umber", label: "Garden", effort: "high" });
  expect(botFile(sourceId, "AGENTS.md")).toBe(AGENTS);
});

test("#7097: Duplicate keeps Tab and Escape in its dialog, then gives focus back to the Work drawer", async ({
  page,
}) => {
  await seedBot(URL, "Ochrewood");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Ochrewood(,|$)/ })
    .click();
  await page.setViewportSize({ width: 1100, height: 700 });
  const work = page.getByTestId("work-panel");
  if (!(await work.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await expect(work).toHaveAttribute("role", "dialog");
  await openBotSettings(page);
  const duplicate = work.getByRole("button", { name: "Duplicate…", exact: true });
  await duplicate.click();
  const dialog = page.getByTestId("duplicate-bot");
  const name = dialog.getByTestId("copy-name");
  await expect(name).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(name).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(work).toBeVisible();
  await expect(duplicate).toBeFocused();
});

test("#4243: a given file that can't be read stops the copy and is named, and once it is removed on the Knowledge page the copy is made without it", async ({
  page,
}) => {
  const engine = await startRecordingEngine();
  try {
    const botId = await seedBot(engine.url, "Otto");
    for (const name of ["hotel.txt", "trip.txt"])
      await seedCommand(engine.url, (stamp) => ({
        type: "addBotReference",
        botId,
        name,
        text: `${name}\n`,
        stamp,
      }));
    chmodSync(join(engine.home, "bots", botId, "references", "trip.txt"), 0o000);
    const folders = () => readdirSync(join(engine.home, "bots")).sort();
    const before = folders();

    const bots = page.getByTestId("bot-list");
    const pane = page.getByTestId("work-panel");
    const file = (name: string) =>
      page.getByTestId("knowledge-has").locator(`[data-kind="file"][data-name="${name}"]`);
    const openKnowledge = async () => {
      await pane.getByRole("button", { name: /^Knowledge/ }).click();
      await expect(page.getByTestId("knowledge-page")).toBeVisible();
    };
    await page.goto(engine.url);
    await bots.getByRole("button", { name: /^Otto(,|$)/ }).click();
    if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    await pane.getByRole("button", { name: "Duplicate…", exact: true }).click();
    const dialog = page.getByTestId("duplicate-bot");
    await dialog.getByTestId("copy-send").click();
    await expect(dialog.getByTestId("copy-note")).toHaveText(
      "Couldn't duplicate Otto. trip.txt can't be read, so Otto wasn't copied. Remove it from Otto's Knowledge, or try again.",
    );
    // No bot is left of it, in the list or on disk.
    await expect(bots.getByRole("button", { name: /^Otto copy/ })).toHaveCount(0);
    expect(folders()).toEqual(before);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // What it said to do: its row says it isn't there, and its Remove takes it off the list.
    await openKnowledge();
    const trip = file("trip.txt");
    await expect(trip).toHaveAttribute("data-missing", "");
    await trip.getByRole("button", { name: "Options for trip.txt" }).click();
    await trip.getByRole("button", { name: "Remove", exact: true }).click();
    await trip.getByRole("button", { name: "Remove file" }).click();
    await expect(trip).toHaveCount(0);
    await expect(file("hotel.txt")).toBeVisible();
    await pane.getByRole("button", { name: "Back to settings" }).click();

    await pane.getByRole("button", { name: "Duplicate…", exact: true }).click();
    await expect(dialog.getByTestId("copy-name")).toHaveValue("Otto copy");
    await dialog.getByTestId("copy-send").click();
    await expect(dialog).toHaveCount(0);
    const copy = bots.getByRole("button", { name: /^Otto copy(,|$)/ });
    await expect(copy).toHaveAttribute("aria-current", "true");
    await openBotSettings(page);
    await openKnowledge();
    await expect(file("hotel.txt")).toBeVisible();
    await expect(file("trip.txt")).toHaveCount(0);
  } finally {
    await engine.stop();
  }
});
