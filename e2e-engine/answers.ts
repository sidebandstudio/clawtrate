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

/** The host's result for one command a page sent on its bridge. */
type Result = { ok: boolean; error?: string };

/**
 * The page's bridge socket, tapped before it opens: each answer to a question it sends, with the
 * host's result once it comes, and a hold on everything the host says to the page, so a window
 * doesn't learn of another's answer before it has pressed.
 */
export async function watchAnswer(page: Page, choice: string) {
  const answers: { id: string; result?: Result }[] = [];
  let holding = false;
  let held: (() => void)[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: string; command?: { type: string } };
      if (request.command?.type === "answerQuestion") answers.push({ id: request.id });
      server.send(message);
    });
    server.onMessage((message) => {
      const response = JSON.parse(String(message)) as Result & { type: string; id?: string };
      const answer = answers.find((each) => each.id === response.id);
      if (response.type === "result" && answer !== undefined)
        answer.result = { ok: response.ok, ...(response.ok ? {} : { error: response.error }) };
      if (holding) held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  return {
    answers,
    choice,
    press: () =>
      page.getByTestId("question-card").getByRole("button", { name: choice, exact: true }).click(),
    hold: () => void (holding = true),
    /** What was held goes to the page, in order, and the host speaks to it freely again. */
    letGo() {
      for (const send of held) send();
      held = [];
      holding = false;
    },
  };
}

type Answer = Awaited<ReturnType<typeof watchAnswer>>;

/** Both windows send their choice before either sees the update. Return the one the host took. */
export async function answerFromBoth(first: Answer, second: Answer): Promise<string> {
  first.hold();
  second.hold();
  try {
    await Promise.all([first.press(), second.press()]);
    await expect
      .poll(() => [first.answers[0]?.result, second.answers[0]?.result])
      .toEqual(
        expect.arrayContaining([
          { ok: true },
          { ok: false, error: "That question is no longer open." },
        ]),
      );
    expect([first.answers.length, second.answers.length]).toEqual([1, 1]);
    return first.answers[0]!.result!.ok ? first.choice : second.choice;
  } finally {
    first.letGo();
    second.letGo();
  }
}
