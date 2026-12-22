// Export and import on the engine (docs/parity.md F-049, F-265): a bot exported from its settings
// as the browser's download, the file read back; then that file imported on a second engine of
// this check's own, after its review, each setting read back from that engine's `bot.json` and
// the bot's own files there.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { BotReferences } from "../packages/core/src/index.ts";
import { botFile, botNamed, botsRoot, keptBot, pictureBytes } from "./bot-folder.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { PNG, seedBot, seedCommand, seedFullBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const AGENTS = "# Vetch\n\nKeep the garden notes short.\n";
const JOB = "Keeps the garden notes and says when to water.";

test("F-049 F-265: a bot exported to a file holding exactly what it showed is imported on another engine", async ({
  page,
}) => {
  const botId = await seedFullBot(URL, "Vetch", { label: "Garden", job: JOB, agents: AGENTS });
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Vetch(,|$)/ })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await pane.getByRole("button", { name: "Export…", exact: true }).click();
  const dialog = page.getByTestId("export-bot");
  await expect(dialog.getByTestId("export-facts")).toContainText("codex/gpt-5");
  await dialog.getByRole("checkbox", { name: /How it works/ }).check();
  await dialog.getByRole("checkbox", { name: /Personality/ }).check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByTestId("export-save").click(),
  ]);
  expect(download.suggestedFilename()).toBe("vetch.clawtrate-bot.json");
  const file = readFileSync(await download.path(), "utf8");
  const exported = JSON.parse(file);
  expect(exported.format).toBe("clawtrate.bot");
  expect(exported.formatVersion).toBe(1);
  expect(exported.bot).toEqual({
    name: "Vetch",
    label: "Garden",
    picture: PNG,
    model: "codex/gpt-5",
    effort: "high",
    job: JOB,
    instructions: { "AGENTS.md": AGENTS, "SOUL.md": `${JOB}\n` },
  });
  expect(botFile(botId, "AGENTS.md")).toBe(AGENTS);

  // A second engine, of this check's own, takes the file.
  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.locator(".rail-footer .gateway-pill").click();
    await page
      .getByRole("menu", { name: "Computer and settings" })
      .getByRole("menuitem", { name: "Import a bot file…" })
      .click();
    const review = page.getByTestId("import-bot");
    await review.getByTestId("import-input").setInputFiles({
      name: "vetch.clawtrate-bot.json",
      mimeType: "application/json",
      buffer: Buffer.from(file),
    });
    await expect(review.getByRole("heading", { name: "Add Vetch?" })).toBeVisible();
    // Nothing was made by reading it.
    expect(botNamed("Vetch", record.run)).toBeNull();
    await expect(review.getByTestId("import-add")).toBeEnabled();
    await review.getByTestId("import-add").click();
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Vetch(,|$)/ }),
    ).toBeVisible();

    const madeId = botNamed("Vetch", record.run);
    expect(madeId).not.toBeNull();
    // The engine takes a file's model and effort only as its own agents list them: the web
    // host's scripted agents list none, so the bot runs on the agent's default, with no effort.
    const made = keptBot(madeId!, record.run)!;
    expect(made).toMatchObject({
      name: "Vetch",
      label: "Garden",
      agent: "codex",
      model: null,
      effort: null,
    });
    // The picture's own bytes there are the file's, which are the exported bot's own.
    const picture = Buffer.from(String(exported.bot.picture).split(",")[1]!, "base64");
    expect(pictureBytes(botId)).toEqual(picture);
    expect(pictureBytes(madeId!, record.run)).toEqual(picture);
    expect(botFile(madeId!, "AGENTS.md", record.run)).toBe(AGENTS);
    expect(botFile(madeId!, "SOUL.md", record.run)).toBe(`${JOB}\n`);
  } finally {
    cleanUpEngine(record);
  }
});

test("#3870: a bot exported and imported on another engine keeps the files its owner gave it, and only those", async ({
  page,
}) => {
  const TRIP = { name: "trip.txt", text: "Train at 9:15 AM.\r\nPlatform 4\n" };
  const NOTES = { name: "notes.md", text: "# Notes\n\nBring the keys.\n" };
  const botId = await seedBot(URL, "Loosestrife");
  for (const file of [TRIP, NOTES])
    await seedCommand(URL, (stamp) => ({ type: "addBotReference", botId, ...file, stamp }));
  // One the bot wrote beside them itself.
  writeFileSync(join(botsRoot(), botId, "references", "own.txt"), "The bot's own.\n");

  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Loosestrife(,|$)/ })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  await pane.getByRole("button", { name: "Export…", exact: true }).click();
  const dialog = page.getByTestId("export-bot");
  const given = dialog.getByTestId("export-given");
  await expect(given.getByRole("checkbox")).toHaveCount(2);
  await expect(given).not.toContainText("own.txt");
  for (const { name } of [TRIP, NOTES]) await given.getByRole("checkbox", { name }).check();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByTestId("export-save").click(),
  ]);
  const file = readFileSync(await download.path());
  expect(JSON.parse(file.toString("utf8"))).toMatchObject({
    formatVersion: 2,
    bot: { name: "Loosestrife", references: [NOTES, TRIP] },
  });

  const record = engineRecord();
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await page.goto(host.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    await page.locator(".rail-footer .gateway-pill").click();
    await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
    const review = page.getByTestId("import-bot");
    await review.getByTestId("import-input").setInputFiles({
      name: "tormentil.clawtrate-bot.json",
      mimeType: "application/json",
      buffer: file,
    });
    await expect(review.getByTestId("import-given")).toContainText("trip.txt");
    expect(botNamed("Loosestrife", record.run)).toBeNull();
    await review.getByTestId("import-add").click();
    await expect(review).toHaveCount(0);

    const madeId = botNamed("Loosestrife", record.run)!;
    for (const { name, text } of [TRIP, NOTES])
      expect(botFile(madeId, join("references", name), record.run)).toBe(text);
    expect(existsSync(join(botsRoot(record.run), madeId, "references", "own.txt"))).toBe(false);
    // They are the bot's given files there too, as its Knowledge page lists them.
    const { files } = await seedCommand<BotReferences>(host.url, () => ({
      type: "listBotReferences",
      botId: madeId,
    }));
    // Each says that it came with an import (#4289).
    expect(
      files
        .map(({ name, missing, imported }) => [name, missing === true, imported === true])
        .sort(),
    ).toEqual([
      ["notes.md", false, true],
      ["trip.txt", false, true],
    ]);
  } finally {
    cleanUpEngine(record);
  }
});

test("#3632: the four website downloads open for review and add bots with their own jobs", async ({
  page,
}) => {
  await seedBot(URL, "Redbud");
  await page.goto(URL);
  await expect(page.getByTestId("plus")).toBeVisible();
  for (const slug of ["inbox-triage", "meeting-prep", "research", "daily-brief"]) {
    const name = `${slug}.clawtrate-bot.json`;
    const buffer = readFileSync(new globalThis.URL(`../site/bots/${name}`, import.meta.url));
    const bot = JSON.parse(buffer.toString("utf8")).bot;
    await page.locator(".rail-footer .gateway-pill").click();
    await page.getByRole("menuitem", { name: "Import a bot file…" }).click();
    const review = page.getByTestId("import-bot");
    await review
      .getByTestId("import-input")
      .setInputFiles({ name, mimeType: "application/json", buffer });
    await expect(review.getByRole("heading", { name: `Add ${bot.name}?` })).toBeVisible();
    await expect(review.getByRole("textbox", { name: "What is it for?" })).toHaveValue(bot.job);
    expect(botNamed(bot.name)).toBeNull();
    await review.getByTestId("import-add").click();
    await expect(review).toHaveCount(0);
    expect(botFile(botNamed(bot.name)!, "SOUL.md")).toBe(`${bot.job}\n`);
  }
});
