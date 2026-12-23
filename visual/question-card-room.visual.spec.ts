// A question of more than one sentence reads as text across its card's whole width, and its card
// stands as far under the person's message as any card of the family does (#4731).
import { test, type Page } from "@playwright/test";
import type { QuestionCard } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const KEY = "agent:otto:transcode-cache";
const PROSE =
  "I read the planting notes for the north beds, and the frost comes early this year. The " +
  "seedlings are still small and the cover only reaches half of them. Should I move the pots " +
  "inside before Friday, or leave them under the cover until the weekend?";

type Host = { clawtrateFixture: Fixture };

/** The open question's own card, its question `question` in place of the fixture's. */
const ask = (page: Page, question: string) =>
  page.evaluate(
    ({ key, question }) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const questions = chat.questions.map((card: QuestionCard) => ({
          ...card,
          questions: card.questions.map((item) => ({ ...item, question })),
        }));
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, questions } } };
      }),
    { key: KEY, question },
  );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`a question's card at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4731: a question of several sentences fills its card's width on every line but its last", async ({
      page,
    }) => {
      await openFixture(page, "scene=question-single");
      await ask(page, PROSE);
      await settle(page);
      const title = page.getByTestId("question-card").locator(".request-title");
      await expect(title).toHaveAttribute("data-prose", /.+/);
      const lines = await title.evaluate((element) => {
        const { width } = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        // Each line's width, from its boxes.
        const rows = new Map<number, { left: number; right: number }>();
        for (const box of range.getClientRects()) {
          if (box.width === 0) continue;
          const top = Math.round(box.top);
          const row = rows.get(top) ?? { left: box.left, right: box.right };
          rows.set(top, {
            left: Math.min(row.left, box.left),
            right: Math.max(row.right, box.right),
          });
        }
        return [...rows.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, row]) => (row.right - row.left) / width);
      });
      expect(lines.length).toBeGreaterThan(1);
      for (const share of lines.slice(0, -1)) expect(share).toBeGreaterThan(0.85);
    });

    test("#4731: the card stands under the person's message at the gap of the person's message after a card", async ({
      page,
    }) => {
      await openFixture(page, "scene=question-single");
      await settle(page);
      const { gap, chatGap } = await page.getByTestId("question-card").evaluate((card) => {
        const top = card.getBoundingClientRect().top;
        const above = [...document.querySelectorAll('.turn[data-role="user"]')]
          .map((each) => each.getBoundingClientRect().bottom)
          .filter((bottom) => bottom <= top + 1);
        // The gap the person's message keeps after a card, as the conversation resolves it.
        const probe = document.createElement("div");
        probe.style.marginTop = "var(--chat-gap, var(--space-4))";
        card.parentElement!.append(probe);
        const chatGap = parseFloat(getComputedStyle(probe).marginTop);
        probe.remove();
        return { gap: top - Math.max(...above), chatGap };
      });
      expect(chatGap).toBeGreaterThan(8);
      expect(Math.abs(gap - chatGap)).toBeLessThanOrEqual(1);
    });
  });
}
