// The folded lines of messages between bots, in the real app, against a real engine of this file's
// own with scripted agents (#4853): the first words show without the marks of their Markdown, wide
// and at phone width, and the opened message is all there, drawn as a reply is (#4887).
import { expect, test } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const ASKED = "## When is *everyone* free?\n\nAsk about snake_case_name too.";
const ANSWERED = "**Thursday at 5:30 PM** suits 2 * 3 people.\n\n- June\n- Otto";

let own: RecordingEngine;

test.beforeAll(async () => {
  own = await startRecordingEngine({
    answer: (_text, _opened, words) => {
      if (words.includes("Find a time"))
        return [
          {
            ...{ type: "tool", id: "a1", tool: "message_bot" },
            input: { bot: "June", message: ASKED },
          },
        ];
      if (words.includes("When is")) return [{ type: "say", pieces: [ANSWERED] }];
      return [{ type: "say", pieces: ["Thursday it is."] }];
    },
  });
  for (const name of ["Pip", "June"]) await seedBot(own.url, name, "full");
});
test.afterAll(() => own?.stop());

test("#4853: the lines of a message sent and one that came back show plain words, and open to the message drawn as a reply", async ({
  page,
}) => {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .click();
  await page.getByTestId("composer-input").fill("Find a time");
  await page.getByTestId("composer-input").press("Enter");
  await expect(page.getByTestId("transcript")).toContainText("Thursday it is.");

  const sent = page.getByTestId("messaged-card");
  const back = page.getByTestId("received-card");
  const lines = [
    [sent, "When is everyone free?", "Messaged June: When is everyone free? Replied."],
    [
      back,
      "Thursday at 5:30 PM suits 2 * 3 people.",
      "Message from June: Thursday at 5:30 PM suits 2 * 3 people. Completed.",
    ],
  ] as const;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [card, words, name] of lines) {
      const line = card.locator(":scope > summary");
      await expect(line.locator(".peer-line-first")).toHaveText(words);
      await expect(line).toHaveAttribute("title", words);
      await expect(line).toHaveAccessibleName(name);
      await expect(line).toBeInViewport();
    }
  }
  await back.locator(":scope > summary").click();
  const opened = back.locator(".exchange-text");
  await expect(opened.locator("p")).toHaveText("Thursday at 5:30 PM suits 2 * 3 people.");
  await expect(opened.locator("strong")).toHaveText("Thursday at 5:30 PM");
  await expect(opened.locator("li")).toHaveText(["June", "Otto"]);
  await expect(opened).not.toContainText("**");
});
