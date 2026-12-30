// A person makes a bot team in Settings and puts it to work, against a real engine of this file's
// own with scripted agents: the team is the engine's, its chat is a task of its lead's, and
// removing the team leaves both bots and the chat.
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer, type Viewer } from "./viewer.ts";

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

async function openTeams(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "Bot teams", exact: true })
    .click();
  return page.getByTestId("settings");
}

test("#4322: a person makes a bot team, opens its chat with the example in the box, and removes the team", async ({
  page,
}) => {
  const pip = await seedBot(own.url, "Pip");
  const june = await seedBot(own.url, "June");
  await page.goto(own.url);
  await expect(page.getByTestId("bot-list")).toContainText("June");

  let settings = await openTeams(page);
  await expect(settings.getByText("No bot teams")).toBeVisible();
  await settings.getByTestId("new-team").click();
  const sheet = page.getByTestId("bot-team-sheet");
  await sheet.getByLabel("Team name").fill("Homes");
  await sheet.getByLabel("Shared goal").fill("Find a flat.");
  await sheet.getByRole("checkbox", { name: "Pip" }).check();
  await sheet.getByRole("checkbox", { name: "June" }).check();
  await sheet.getByLabel("Example task").fill("Compare two flats.");
  await sheet.getByRole("button", { name: "Set roles" }).click();
  await sheet.getByRole("textbox", { name: "June" }).fill("Reads the listings");
  await sheet.getByRole("button", { name: "Create team" }).click();
  await expect(settings.getByText("2 bots · Pip leads")).toBeVisible();
  await expect
    .poll(() => viewer.state().botTeams)
    .toMatchObject([
      {
        ...{ name: "Homes", goal: "Find a flat.", example: "Compare two flats.", leadBotId: pip },
        members: [
          { botId: pip, role: "" },
          { botId: june, role: "Reads the listings" },
        ],
      },
    ]);

  // Its chat opens with the example in the message box; nothing is sent.
  await settings.getByTestId("try-in-chat").click();
  await expect(settings).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveValue("Compare two flats.");
  await expect.poll(() => viewer.state().botTeams?.[0]?.chatKey ?? null).not.toBeNull();
  const chat = viewer.state().botTeams![0]!.chatKey!;
  expect(viewer.state().tasksByBot[pip]?.map((task) => task.key)).toContain(chat);

  settings = await openTeams(page);
  await settings.getByTestId("remove-team").click();
  await expect(settings.getByTestId("rail-notice")).toContainText("Bot team removed");
  await expect.poll(() => viewer.state().botTeams).toEqual([]);
  await settings.getByRole("button", { name: "Undo" }).click();
  await expect(settings.getByText("2 bots · Pip leads")).toBeVisible();
  await expect.poll(() => viewer.state().botTeams?.[0]?.chatKey).toBe(chat);
});

test("#6467: open Bot teams beside Routines with a full or folded sidebar and return to the draft", async ({
  page,
}) => {
  await seedBot(own.url, "Hazel");
  await seedBot(own.url, "Mars");
  await page.goto(own.url);
  await expect(page.getByTestId("bot-list")).toContainText("Mars");
  const rail = page.getByRole("navigation", { name: "Bots" });
  const teams = rail.getByRole("button", { name: "Bot teams", exact: true });
  const draft = page.getByTestId("composer-input");
  await draft.fill("Save the apartment shortlist for me");
  const before = viewer.state().botTeams;
  for (const folded of [false, true]) {
    if (folded) await rail.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(rail.getByRole("button", { name: "Routines", exact: true })).toBeVisible();
    await expect(teams).toBeVisible();
    if (folded) await teams.press("Enter");
    else await teams.click();
    await expect(page.getByTestId("settings").getByTestId("new-team")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(draft).toHaveValue("Save the apartment shortlist for me");
    await expect(
      rail.getByRole("button", { name: folded ? "Expand sidebar" : "Collapse sidebar" }),
    ).toBeVisible();
    expect(viewer.state().botTeams).toEqual(before);
  }
});
