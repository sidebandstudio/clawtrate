// A bot that asked two others and has read one answer, in the real app, against a real engine of
// this file's own with scripted agents (#4854): nothing says it finished while the second is still
// at work, live and after a reload; a round that ends with no words still says so.
import { expect, test, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const asks = (id: string, bot: string, message: string): ScriptStep => ({
  ...{ type: "tool", id, tool: "message_bot" },
  input: { bot, message },
});
const says = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
const HELD: ScriptStep = { type: "pause", ms: 1 };

let own: RecordingEngine;

test.beforeEach(async () => {
  own = await startRecordingEngine({
    answer: (_text, _opened, words) => {
      if (words.includes("Plan the trip"))
        return [asks("a1", "June", "Look up trains"), asks("a2", "Otto", "Look up rooms")];
      if (words.includes("Plan it again"))
        return [asks("b1", "June", "Look up trains"), asks("b2", "Otto", "Look up tents")];
      if (words.includes("Plan the way back"))
        return [asks("c1", "June", "Look up trains"), asks("c2", "Otto", "Say nothing")];
      if (words.includes("Look up trains")) return [says("Trains run hourly.")];
      if (words.includes("Look up rooms")) return [HELD, says("Two rooms are left.")];
      if (words.includes("Look up tents")) return [HELD, says("No tents are left.")];
      if (words.includes("Say nothing")) return [HELD];
      if (words.includes("Two rooms are left")) return [says("Train and room are set.")];
      // Pip reads the other answers and says nothing.
      return [];
    },
  });
  for (const name of ["Pip", "June", "Otto"]) await seedBot(own.url, name, "full");
});
test.afterEach(() => own?.stop());

const open = (page: Page) =>
  page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .click();
const say = async (page: Page, text: string) => {
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-input").press("Enter");
};

test("#4854: no line between two helpers' answers, live and after a reload; the round's last run with no words has it", async ({
  page,
}) => {
  await page.goto(own.url);
  await open(page);
  const line = page.getByTestId("no-reply");
  const answers = page.getByTestId("received-card");
  const read = answers.and(page.locator('[data-state="completed"]'));

  await say(page, "Plan the trip");
  // Pip has read June's answer and said nothing; Otto is still at work.
  await expect(read).toHaveCount(1);
  await expect.poll(() => own.waiting()).toBe(1);
  await expect(line).toHaveCount(0);
  await page.reload();
  await expect(read).toHaveCount(1);
  await expect(line).toHaveCount(0);
  own.release();
  await expect(page.getByTestId("transcript")).toContainText("Train and room are set.");
  await expect(read).toHaveCount(2);
  await expect(line).toHaveCount(0);

  // The second answer is read with no words either: one line, under it.
  await say(page, "Plan it again");
  await expect(read).toHaveCount(3);
  await expect.poll(() => own.waiting()).toBe(1);
  await expect(line).toHaveCount(0);
  own.release();
  await expect(read).toHaveCount(4);
  await expect(line).toHaveText("Pip finished without replying.");
  const below = async () => {
    const [said, last] = [await line.last().boundingBox(), await answers.last().boundingBox()];
    return said!.y > last!.y;
  };
  expect(await below()).toBe(true);
  await page.reload();
  await expect(read).toHaveCount(4);
  await expect(line).toHaveText("Pip finished without replying.");

  // The second helper ends with nothing said: no answer comes, and the line says so.
  await say(page, "Plan the way back");
  await expect(read).toHaveCount(5);
  await expect.poll(() => own.waiting()).toBe(1);
  await expect(line).toHaveCount(1);
  own.release();
  await expect(line).toHaveCount(2);
  expect(await below()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(line).toHaveCount(2);
});
