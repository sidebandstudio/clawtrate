// A person describes a bot team in a chat, on a real engine of this file's own with scripted agents:
// the button in Settings opens the chat with the start of a sentence, the bot proposes the team as a
// card, and nothing is made until the person has reviewed and saved it.
import { expect, test } from "@playwright/test";
import { TEAM_PROPOSED, teamAsk } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, stampOf, type Viewer } from "./viewer.ts";

let own: RecordingEngine;
let viewer: Viewer;

test.beforeAll(async () => {
  own = await startRecordingEngine();
  viewer = await openViewer(own.url);
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

test("#4322: a person describes a bot team, reviews the bot's proposal, and saves it", async ({
  page,
}) => {
  const pip = await seedBot(own.url, "Pip");
  const june = await seedBot(own.url, "June");
  await page.goto(own.url);
  await expect(page.getByTestId("bot-list")).toContainText("June");
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "Bot teams", exact: true })
    .click();
  const settings = page.getByTestId("settings");
  await settings.getByRole("button", { name: "Describe a team" }).click();
  await page.getByTestId("describe-team-sheet").getByRole("button", { name: "Open chat" }).click();

  // The start of a sentence, for the person to finish: nothing is sent.
  const box = page.getByTestId("composer-input");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("Set up a bot team to ");
  expect(own.turns).toEqual([]);
  await page.keyboard.type("find a flat, with Pip and June");
  await page.keyboard.press("Enter");

  const card = page.getByTestId("transcript").getByTestId("team-proposal");
  await expect(card.getByRole("heading")).toHaveText("New bot team: Homes");
  await expect(card.getByRole("listitem")).toHaveText([
    "Pip LeadPlans the week",
    "JuneReads the listings",
  ]);
  await expect(page.getByTestId("transcript")).toContainText(TEAM_PROPOSED);
  expect(viewer.state().botTeams).toEqual([]);

  // What the person left in the sheet is what is saved.
  await card.getByRole("button", { name: "Review" }).click();
  const sheet = page.getByTestId("bot-team-sheet");
  await expect(sheet.getByLabel("Shared goal")).toHaveValue("Find a flat.");
  await sheet.getByLabel("Team name").fill("Flats");
  await sheet.getByRole("button", { name: "Edit members" }).click();
  await expect(sheet.getByLabel("Example task")).toHaveValue("Compare two flats.");
  await sheet.getByRole("button", { name: "Done" }).click();
  await sheet.getByRole("textbox", { name: "Pip" }).fill("Books the visits");
  await sheet.getByRole("button", { name: "Create team" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(card).toContainText("Created the bot team Flats.");
  await expect
    .poll(() => viewer.state().botTeams)
    .toMatchObject([
      {
        ...{ name: "Flats", goal: "Find a flat.", example: "Compare two flats.", leadBotId: pip },
        members: [
          { botId: pip, role: "Books the visits" },
          { botId: june, role: "Reads the listings" },
        ],
      },
    ]);

  // The engine keeps the receipt on the card.
  await page.reload();
  await expect(card).toContainText("Created the bot team Flats.");
  await card.getByRole("button", { name: "Open the bot team Flats" }).click();
  await expect(settings.locator("#sp-team-name")).toHaveText("Flats");
});

test("#4322: a suggested bot removed while Review team is open is named there, and the engine's refusal says so", async ({
  page,
}) => {
  await seedBot(own.url, "Fern");
  const otto = await seedBot(own.url, "Otto");
  await page.goto(own.url);
  await page.getByTestId("bot-list").getByRole("button", { name: /^Fern/ }).first().click();
  const box = page.getByTestId("composer-input");
  await box.fill(teamAsk("Fern", "Otto"));
  await box.press("Enter");
  const card = page.getByTestId("transcript").getByTestId("team-proposal");
  await card.getByRole("button", { name: "Review" }).click();
  const sheet = page.getByTestId("bot-team-sheet");
  await sheet.getByLabel("Team name").fill("Flat hunt");
  const teams = viewer.state().botTeams;

  // Deleted in another window, as the delete dialog does it.
  const read = await viewer.call<{ confirm: { text: string } }>({
    type: "readBotDelete",
    botId: otto,
  });
  await viewer.call({
    ...{ type: "deleteBot", botId: otto, stamp: stampOf(viewer), deleteFiles: false },
    ...{ reviewed: read, typed: read.confirm.text },
  });
  await expect(sheet.getByRole("textbox", { name: "Otto was removed." })).toBeVisible();
  await sheet.getByRole("button", { name: "Create team" }).click();
  await expect(sheet.getByRole("alert")).toHaveText(
    "Otto was removed since this was proposed. Ask for a new proposal.",
  );
  await expect(sheet.getByLabel("Team name")).toHaveValue("Flat hunt");
  expect(viewer.state().botTeams).toEqual(teams);
});
