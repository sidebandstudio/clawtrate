// A request to another bot that begins with an indented line and ends with a line break, in the real
// app against an engine of this file's own with scripted agents (#6593): the helper gets it to the
// letter, and the opened card and the full exchange show what it got, each request with its reply.
import { expect, test } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const CODE = "    if gate.ready:\n        gate.open()\n";
const SETTINGS = "  gate:\n    open: 06:00\n\nKeep the spaces.\n";
const FIXED = "The gate opens when it is ready.";
const SET = "The gate opens at six.";

let own: RecordingEngine;

test.beforeAll(async () => {
  const ask = (id: string, message: string, end: string) => [
    {
      ...{ type: "tool" as const, id, tool: "message_bot" },
      input: { bot: "June", message, wait: true },
    },
    { type: "say" as const, pieces: [end] },
  ];
  own = await startRecordingEngine({
    answer: (_text, _opened, words) => {
      if (words.includes("Check the code")) return ask("a1", CODE, "June checked the code.");
      if (words.includes("Check the times")) return ask("a2", SETTINGS, "June checked the times.");
      return [{ type: "say", pieces: [words.includes("gate.ready") ? FIXED : SET] }];
    },
  });
  for (const name of ["Pip", "June"]) await seedBot(own.url, name, "full");
});
test.afterAll(() => own?.stop());

test("#6593: an indented request shows as the helper got it, spaces and last line break too, each with its own reply", async ({
  page,
}) => {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .click();
  for (const [asked, end] of [
    ["Check the code", "June checked the code."],
    ["Check the times", "June checked the times."],
  ] as const) {
    await page.getByTestId("composer-input").fill(asked);
    await page.getByTestId("composer-input").press("Enter");
    await expect(page.getByTestId("transcript")).toContainText(end);
  }
  // What June's program was given, under the line that says who asked.
  for (const text of [CODE, SETTINGS])
    expect(own.contexts.filter((context) => context?.includes(`]\n${text}`))).toHaveLength(1);

  const cards = page.getByTestId("transcript").getByTestId("messaged-card");
  await expect(cards).toHaveCount(2);
  for (const [at, said] of [
    [CODE, FIXED],
    [SETTINGS, SET],
  ].entries()) {
    const card = cards.nth(at);
    await card.locator(":scope > summary").click();
    await expect.poll(() => card.locator(".exchange-text").allTextContents()).toEqual(said);
  }
  await cards.first().getByRole("button", { name: "Open full exchange" }).click();
  const rows = page
    .getByTestId("exchange")
    .getByRole("list", { name: /^Messages between/ })
    .locator(":scope > li");
  await expect(rows).toHaveCount(4);
  expect(await rows.locator("b").allTextContents()).toEqual(["Pip", "June", "Pip", "June"]);
  expect(await rows.locator(".exchange-words").allTextContents()).toEqual([
    CODE,
    FIXED,
    SETTINGS,
    SET,
  ]);
});
