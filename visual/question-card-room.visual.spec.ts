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
      const line = title.locator(".question-line");
      await expect(line).toHaveCSS("text-wrap-style", "pretty");
      const { actual, expected } = await line.evaluate((element, text) => {
        const header = element.closest("header")!;
        const dismiss = header.querySelector("button")!;
        const width =
          header.getBoundingClientRect().width -
          dismiss.getBoundingClientRect().width -
          parseFloat(getComputedStyle(header).columnGap);
        // A whole word can leave more than 15% of a narrow line empty.
        const probe = document.createElement("div");
        Object.assign(probe.style, {
          position: "fixed",
          visibility: "hidden",
          width: width + "px",
          font: getComputedStyle(element).font,
          whiteSpace: "pre-line",
          textWrap: "pretty",
        });
        probe.textContent = text;
        document.body.append(probe);
        const widths = (paragraph: Element) => {
          const range = document.createRange();
          range.selectNodeContents(paragraph);
          return [...range.getClientRects()].map((rect) => Math.round(rect.width));
        };
        const expected = widths(probe);
        probe.remove();
        return { actual: widths(element), expected };
      }, PROSE);
      expect(actual.length).toBeGreaterThan(1);
      expect(actual).toEqual(expected);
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
