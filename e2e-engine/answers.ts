// A bot's question answered on the engine, as the conversation draws it: its card is gone, and
// the answer is the person's own message, with the question one muted line above it.
import { expect, type Page } from "@playwright/test";

/** The person's message of these words, as the transcript draws it. */
export const answerRow = (page: Page, words: string) =>
  page
    .getByTestId("transcript")
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ has: page.getByText(words, { exact: true }) });

/** `question` answered with `words`: no card of it, and the answer under its question. */
export async function answeredAs(page: Page, question: string, words: string): Promise<void> {
  const row = answerRow(page, words);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("question-quote")).toHaveText(question);
  await expect(page.getByTestId("question-card").filter({ hasText: question })).toHaveCount(0);
}
