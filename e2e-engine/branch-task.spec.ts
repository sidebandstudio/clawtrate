import { expect, test } from "@playwright/test";
import { openTask } from "./handed.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

test("#8156: a task started at the second reply resumes there after a restart and links back to that reply", async ({
  page,
}) => {
  const engine = await startScriptEngine({
    answer: ({ text }) => [{ type: "say", pieces: [`Answer for ${text}`] }],
  });
  try {
    const bot = await seedBot(engine.url, "Fern");
    await seedTask(engine.url, bot, "Garden plans");
    await openTask(page, engine.url, "Fern", "Garden plans");
    const transcript = page.getByTestId("transcript");
    const field = page.getByTestId("composer-input");
    const send = async (text: string) => {
      await field.fill(text);
      await field.press("Enter");
      await expect(transcript.getByText(`Answer for ${text}`, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop Fern" })).toHaveCount(0);
    };
    await send("Plant peas");
    await send("Choose a trellis");
    await send("Pick tomatoes");
    await field.fill("Keep this draft");
    const reply = transcript
      .getByTestId("message")
      .filter({ hasText: "Answer for Choose a trellis" });
    await reply.hover();
    await reply.getByRole("button", { name: "More for Fern's message" }).click();
    await page.getByRole("menuitem", { name: "New task from here" }).click();
    const source = transcript
      .getByTestId("engine-line")
      .getByRole("button", { name: "“Garden plans”" });
    await expect(source).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await expect(transcript).not.toContainText("Pick tomatoes");
    expect(engine.turns).toHaveLength(3);
    await send("Price the wood");
    const history = engine.turns[3]?.history;
    expect(history).toContain("The person started this task from an earlier reply of yours.");
    expect(history).toContain("\nPlant peas");
    expect(history).toContain("\nChoose a trellis");
    expect(history).toContain("Answer for Plant peas");
    expect(history).toContain("Answer for Choose a trellis");
    expect(history).not.toContain("Pick tomatoes");
    await expect(transcript.getByTestId("engine-line")).toHaveCount(1);
    await engine.drop();
    await engine.back();
    await engine.reopenHost();
    await openTask(page, engine.url, "Fern", "Price the wood");
    await expect(transcript).toContainText("Answer for Price the wood");
    await expect(transcript).not.toContainText("Pick tomatoes");
    await source.click();
    await expect(transcript.locator("[data-found]").first()).toContainText(
      "Answer for Choose a trellis",
    );
    await expect(transcript).toContainText("Answer for Pick tomatoes");
    await expect(transcript).not.toContainText("Price the wood");
  } finally {
    await engine.stop();
  }
});
