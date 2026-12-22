// A brief a person asks a bot for in its chat, in an ordinary turn, on the engine: the bot calls
// `start_brief`, which hands the turn the brief's list with no routine behind it, then
// `publish_brief`, and the brief is stored as its reply with no routine. The page is a viewer of a
// web host on an engine of this file's own (own-engine.ts), so what the brief read is only this
// file's. The web host's scripted agent makes both calls over the engine's tool server when asked
// to write a brief.

import { expect, test, type Locator } from "@playwright/test";
import { ASKED_BRIEF_TITLE } from "../apps/desktop/src/engine/scripted-agents.ts";
import { openTask, withCommands } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

const url = ownEngine();

test.use({ timezoneId: "America/New_York", locale: "en-US" });

/** The brief as drawn: its bot's head, what it read, and nothing needing the person. */
async function drawn(brief: Locator) {
  await expect(brief).toBeVisible();
  await expect(brief.locator("header")).toContainText("Redwing · ");
  await expect(brief.getByTestId("brief-read")).toHaveText("Read nothing.");
  await expect(brief.getByRole("region", { name: "Needs you" })).toContainText(
    "Nothing needs you.",
  );
}

test("#3539: a bot asked for a brief in its chat writes one there, with no routine behind it, drawn as a brief live and from history", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Redwing");
  await seedTask(url(), botId, "Morning catch-up");
  await openTask(page, url(), "Redwing", "Morning catch-up");
  const field = page.getByTestId("composer-input");
  await field.fill("Write me a brief");
  await field.press("Enter");
  const transcript = page.getByTestId("transcript");
  await drawn(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE }));
  // Its stored words are not drawn beside it.
  await expect(transcript.getByRole("heading", { name: ASKED_BRIEF_TITLE })).toHaveCount(1);
  await expect(transcript.getByText("Read nothing.")).toHaveCount(1);
  // The run's rows show only with Show commands on (#3888): the brief stands without them.
  await expect(transcript.getByTestId("tool-call")).toHaveCount(0);
  // Opened again from history, it is still the brief, once.
  await openTask(page, url(), "Redwing", "Morning catch-up");
  await drawn(page.getByTestId("transcript").getByRole("article", { name: ASKED_BRIEF_TITLE }));
  await expect(
    page.getByTestId("transcript").getByTestId("message").getByTestId("brief"),
  ).toHaveCount(1);
  // With Show commands on, the chat marks both calls as made. The brief itself confirms
  // publication.
  await openTask(page, withCommands(url()), "Redwing", "Morning catch-up");
  await drawn(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE }));
  const calls = transcript.getByTestId("tool-call");
  await expect(calls).toHaveCount(2);
  await expect(calls.nth(0)).toHaveAttribute("data-call", "start-brief");
  await expect(calls.nth(1)).toHaveAttribute("data-call", "publish-brief");
  for (const call of await calls.all()) {
    await expect(call).toHaveAttribute("data-status", "made");
  }
  // #3571: each by its own words, folded under the run's count until opened.
  const fold = transcript.locator("details[data-fold]");
  // The run's time follows the count once it has taken a second.
  await expect(fold.locator(":scope > summary")).toHaveText(/^2 actions/);
  await fold.locator(":scope > summary").click();
  await expect(calls.nth(0).locator(":scope > summary")).toHaveAccessibleName(
    "Gathered your brief · Clawtrate",
  );
  await expect(calls.nth(1).locator(":scope > summary")).toHaveAccessibleName(
    "Wrote your brief · Clawtrate",
  );
  await expect(transcript.getByText(/Used a tool|Using a tool/)).toHaveCount(0);
  await expect(transcript.getByRole("heading", { name: ASKED_BRIEF_TITLE })).toHaveCount(1);
});
