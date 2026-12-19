// Repeat this brief on the engine: a bot asked for a brief in its chat writes one with no routine
// behind it, and under it the person turns it into a brief routine that names this chat. The page
// is a viewer of a web host on an engine of this file's own (own-engine.ts). The web host's
// scripted agent writes the brief when asked for one.

import { expect, test } from "@playwright/test";
import { ASKED_BRIEF_TITLE } from "../apps/desktop/src/engine/scripted-agents.ts";
import type { BotRoutines } from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const url = ownEngine();

test.use({ timezoneId: "America/New_York", locale: "en-US" });

test("a brief asked for in a chat is repeated there: one brief routine that names the chat", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Lapwing");
  const chat = await seedTask(url(), botId, "Morning catch-up");
  await openTask(page, url(), "Lapwing", "Morning catch-up");
  const field = page.getByTestId("composer-input");
  await field.fill("Write me a brief");
  await field.press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE })).toBeVisible();
  const repeat = transcript.getByTestId("repeat");
  await repeat.getByRole("button", { name: "Repeat this brief" }).click();
  const card = repeat.getByTestId("repeat-card");
  await expect(card.getByText("This chat", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(repeat.getByTestId("repeat-on")).toContainText("Lapwing sends this brief weekdays");
  await expect(card).toHaveCount(0);
  // As the engine keeps it: one brief routine, its runs in this chat, the phone told.
  const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(kept.routines).toHaveLength(1);
  expect(kept.routines[0]).toMatchObject({
    name: "Lapwing's brief",
    text: "Write my brief.",
    purpose: "brief",
    sharedSessionKey: chat,
    deliver: { chat: true, phone: true },
    enabled: true,
  });
  // Nothing more is offered under it: the chat has its brief routine.
  await expect(repeat.getByTestId("repeat-on").getByRole("button")).toHaveCount(0);
  await expect(repeat.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
});
