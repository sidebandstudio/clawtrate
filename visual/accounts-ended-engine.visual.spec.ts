// The line in a chat whose bot can't use the owner's connected accounts there any more (#3617),
// against approved records, dark, at 1440 and at phone width: a phone nobody marked wrote, with
// where to mark it; then someone else of the team did. The items are the engine client's
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

/** The line after the chat's last message. */
async function withLine(page: Page, engineLine: EngineLine) {
  await openFixture(page, OPEN);
  await onEngine(page);
  await page.evaluate(
    ({ task, engineLine }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const item = {
          id: "ended",
          role: "system" as const,
          timestamp: (transcript.items.at(-1)?.timestamp ?? 0) + 60_000,
          blocks: [],
          model: null,
          messageId: "ended",
          engineLine,
        };
        const changed = { ...transcript, items: [...transcript.items, item] };
        return { ...state, transcripts: { ...state.transcripts, [task]: changed } };
      });
    },
    { task: TASK, engineLine },
  );
  return page.getByTestId("engine-line");
}

const LINES = [
  [
    "phone",
    { kind: "accounts-ended", device: "Phone", mark: "can" },
    "Phone isn't marked as yours, so Otto can't use your connected accounts in this chat. Mark it on this Mac, then start a new chat.",
  ],
  [
    "person",
    { kind: "accounts-ended", name: "Noor" },
    "Noor wrote here, so this chat can't use the owner's connected accounts any more. A new chat can.",
  ],
] as const;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The owner's accounts ended in a chat at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [who, line, words] of LINES)
      test(`#3617: the chat says why its bot can't use the owner's accounts: ${who}`, async ({
        page,
      }) => {
        const shown = await withLine(page, line);
        await expect(shown).toHaveText(words);
        await shown.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`engine-accounts-ended-${who}-dark-${size.name}.png`);
      });
  });
}
