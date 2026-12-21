// Duplicate <Bot> on the engine (docs/parity.md F-048), past what hidden-controls.spec.ts checks
// (the four places and a dialog that asks only for the name): the copy the engine makes has the
// source's settings, read back from its own `bot.json`, and the source's own files as they were.

import { expect, test } from "@playwright/test";
import { botFile, botNamed, keptBot, pictureBytes } from "./bot-folder.ts";
import { PNG, seedFullBot } from "./seed.ts";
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
