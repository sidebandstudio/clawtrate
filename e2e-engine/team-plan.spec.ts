import { expect, test } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openViewer } from "./viewer.ts";

test("#8116: review a plan after reload, take out a step and send only the chosen work to another helper", async ({
  page,
}) => {
  const job = "Compare these two flats.";
  const first = "Check the asking prices.";
  const second = "Book a visit.";
  const received: string[] = [];
  const own = await startRecordingEngine({
    answer: (_text, _opened, words) => {
      received.push(words);
      if (words === job)
        return [
          {
            type: "tool",
            id: "plan",
            tool: "show_team_plan",
            input: {
              steps: [
                { bot: "June", brief: first },
                { bot: "Otto", brief: second },
              ],
            },
          },
          { type: "say", pieces: ["Review the plan and press Start."] },
        ];
      return [
        {
          type: "say",
          pieces: [words === first ? "The first costs less." : "I recommend the first."],
        },
      ];
    },
  });
  const viewer = await openViewer(own.url);
  try {
    for (const name of ["Pip", "June", "Otto"]) await seedBot(own.url, name, "full");
    await page.goto(own.url);
    await expect(page.getByTestId("bot-list")).toContainText("Otto");
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Bot teams", exact: true })
      .click();
    await page.getByTestId("new-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByLabel("Team name").fill("Homes");
    for (const name of ["Pip", "June", "Otto"]) await sheet.getByRole("checkbox", { name }).check();
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("switch", { name: "Show me the plan first" }).click();
    await sheet.getByRole("button", { name: "Create team" }).click();
    await page.getByRole("button", { name: "Open chat", exact: true }).click();
    const input = page.getByTestId("composer-input");
    await input.fill(job);
    await input.press("Enter");
    const card = page.getByTestId("team-plan");
    await expect(card).toContainText(first);
    await expect(page.getByTestId("transcript")).toContainText("Review the plan and press Start.");
    await expect.poll(() => viewer.state().botTeams?.[0]?.planFirst).toBe(true);
    await page.reload();
    await expect(card).toContainText(second);
    await card.getByRole("button", { name: "Take out step 2" }).click();
    await card.getByRole("button", { name: "Step 1: June" }).click();
    await page.getByRole("menuitemradio", { name: "Otto" }).click();
    await card.getByRole("button", { name: "Take out step 1" }).click();
    await card.getByRole("button", { name: "Put back step 1" }).click();
    await expect(card.getByRole("button", { name: "Step 1: Otto" })).toBeVisible();
    await expect(card).toContainText("Nothing has started yet.");
    expect(received).toEqual([job]);
    await card.getByRole("button", { name: "Start", exact: true }).click();
    await expect(card).toContainText("Plan started");
    await expect(card).not.toContainText("Nothing has started yet.");
    await expect(card).toContainText("Taken out");
    await expect(card).toContainText("Otto");
    await expect(page.getByTestId("transcript")).toContainText("I recommend the first.");
    expect(received.filter((words) => words === first)).toHaveLength(1);
    expect(received).not.toContain(second);
  } finally {
    viewer.close();
    await own.stop();
  }
});
