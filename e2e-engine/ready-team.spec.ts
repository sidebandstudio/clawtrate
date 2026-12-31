// Both bots use the same scripted subscription. Only the person sends the example.
import { expect, test } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer } from "./viewer.ts";

test("#8112: on one plan a ready team keeps edits and answers in its own chat in under a minute", async ({
  page,
}) => {
  let helper = "";
  const own = await startRecordingEngine({
    answer: (_text, _opened, words) => {
      if (words === "Find train fares.")
        return [{ type: "say", pieces: ["The train costs 20 euros."] }];
      if (words.includes("weekend in Lisbon"))
        return [
          {
            type: "tool",
            id: "ask",
            tool: "message_bot",
            input: { bot: helper, message: "Find train fares." },
          },
          { type: "say", pieces: ["I asked about the train."] },
        ];
      return undefined;
    },
  });
  const viewer = await openViewer(own.url);
  try {
    const pip = await seedBot(own.url, "Pip", "full");
    await seedBot(own.url, "June", "full");
    await page.goto(own.url);
    await expect(page.getByTestId("bot-list")).toContainText("June");
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Bot teams", exact: true })
      .click();
    await page.getByTestId("new-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("button", { name: "Plan a trip" }).press("Enter");
    await expect(sheet.getByLabel("Team name")).toBeFocused();
    await expect(sheet.getByLabel("Team name")).toHaveValue("Plan a trip");
    await sheet.getByLabel("Team name").fill("Weekend away");
    await expect(sheet.getByRole("checkbox", { checked: true })).toHaveCount(2);
    await sheet.getByRole("button", { name: "Set roles" }).click();
    const roles = sheet.getByRole("textbox");
    await expect(roles.first()).toHaveValue(/itinerary/);
    await expect(roles.last()).toHaveValue(/travel times/);
    await roles.last().fill("Compare train fares.");
    await expect.poll(() => viewer.state().botTeams).toEqual([]);
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect
      .poll(() => viewer.state().botTeams)
      .toMatchObject([
        {
          name: "Weekend away",
          goal: expect.stringContaining("budget"),
          members: [
            { role: expect.stringContaining("itinerary") },
            { role: "Compare train fares." },
          ],
        },
      ]);
    helper = viewer.state().botTeams![0]!.leadBotId === pip ? "June" : "Pip";
    await page.getByTestId("try-in-chat").click();
    const box = page.getByTestId("composer-input");
    await expect(box).toHaveValue(/weekend in Lisbon/);
    expect(own.turns).toEqual([]);
    await box.press("Enter");
    await expect(page.getByTestId("transcript")).toContainText("I asked about the train.");
    await expect(page.getByTestId("transcript")).toContainText("The train costs 20 euros.");
    await expect.poll(() => viewer.state().botTeams?.[0]?.chatKey).toBeTruthy();
  } finally {
    viewer.close();
    await own.stop();
  }
});
