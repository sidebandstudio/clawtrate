// The engine's `publish_brief` tool on the shared engine. Without a brief routine or a call
// to `start_brief`, the engine refuses the call and publishes nothing. Asked
// to, the web host's scripted agent calls it over the engine's tool server with its session's
// token, as an agent's program does.

import { expect, test } from "@playwright/test";
import { BRIEF_TRIED } from "../apps/desktop/src/engine/scripted-agents.ts";
import { openTask } from "./handed.ts";
import { seedBot, seedTask } from "./seed.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;

test("#3365: without a hand-off the engine refuses publish_brief, and the conversation gets no brief", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Elecampane");
  await seedTask(HOST, botId, "Not a brief");
  await openTask(page, HOST, "Elecampane", "Not a brief");
  const field = page.getByTestId("composer-input");
  await field.fill("Please publish a brief");
  await field.press("Enter");
  const transcript = page.getByTestId("transcript");
  // Said only once the call has ended.
  await expect(transcript.getByText(BRIEF_TRIED)).toBeVisible({ timeout: 30_000 });
  const call = transcript.getByTestId("tool-call");
  await expect(call).toHaveCount(1);
  await expect(call).toHaveAttribute("data-call", "publish-brief");
  await expect(call).toHaveAttribute("data-status", "failed");
  // #3571: read as any refused Clawtrate tool row, in view with the engine's reason.
  const summary = call.locator(":scope > summary");
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAccessibleName("Couldn't write your brief · Clawtrate");
  await expect(summary).toHaveAccessibleDescription(/^Call start_brief before publish_brief\./);
  await expect(transcript.getByText("Quiet night")).toHaveCount(0);
});
