// Getting around a long conversation (#3006): a message found by search lands below the
// header, and a view scrolled back a screen or more always has its way back to the newest.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, settle, SIZES } from "./fixture.ts";

const COUNT = 60;
const FOUND = 20;
const FOUND_TEXT = "Drive two's spare sectors are holding steady at forty.";

/** Otto's disk task, grown to a long conversation, each message with the id search opens it by. */
async function longConversation(page: Page): Promise<void> {
  await openFixture(page, `scene=main&${OTTO_DISK}&search=on`);
  await page.evaluate(
    ({ count, found, foundText }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const task = "agent:otto:disk-space";
        const transcript = state.transcripts[task]!;
        const at = transcript.items.at(-1)!.timestamp ?? 0;
        const items = Array.from({ length: count }, (_, index) => {
          const id = `row-${index}`;
          const role = index % 2 === 0 ? ("user" as const) : ("assistant" as const);
          const text =
            index === found ? foundText : `Check ${index + 1}: the cache folder is still in order.`;
          return {
            id: `${id}:1`,
            role,
            timestamp: at + 60_000 * (index + 1),
            blocks: [
              { kind: "text" as const, text, ...(role === "assistant" ? { messageId: id } : {}) },
            ],
            model: null,
            messageId: id,
          };
        });
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, ...items] },
          },
        };
      });
    },
    { count: COUNT, found: FOUND, foundText: FOUND_TEXT },
  );
  await expect(page.locator(`[data-message="row-${COUNT - 1}"]`)).toBeInViewport();
  await settle(page);
}

const transcript = (page: Page) => page.getByTestId("transcript");
const jump = (page: Page) => page.getByTestId("jump-latest");
const below = (page: Page) =>
  transcript(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`at ${size.name}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    test(`F-033: a message found in the middle of a long conversation opens below the header, whole and ringed`, async ({
      page,
    }) => {
      await longConversation(page);
      await page.keyboard.press("ControlOrMeta+K");
      await page.keyboard.type("spare sectors");
      const result = page
        .getByTestId("search-group-messages")
        .getByRole("option")
        .filter({ hasText: "spare sectors" });
      await expect(result).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("search-palette")).toHaveCount(0);
      await expect(page.locator(`[data-message="row-${FOUND}"]`)).toHaveAttribute(
        "data-found",
        "ring",
      );
      const bubble = page.locator(`[data-message="row-${FOUND}"] .bubble`);
      await settle(page);
      // The ring is drawn just outside the bubble: a few pixels of clearance keep it in view.
      const header = (await page.locator(".conversation-header").boundingBox())!;
      const view = (await transcript(page).boundingBox())!;
      const box = (await bubble.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(header.y + header.height + 4);
      expect(box.y + box.height).toBeLessThanOrEqual(view.y + view.height - 4);
      // Twenty and more messages from the end, the way back to the newest shows.
      await expect(jump(page)).toHaveText("Jump to latest");
      await picture(page, `long-conversation-found-${size.name}.png`);
    });

    test(`F-752: scrolled back a screen or more, Jump to latest shows with nothing new, and takes the view to the end`, async ({
      page,
    }) => {
      await longConversation(page);
      await expect(jump(page)).toHaveCount(0);
      const height = await transcript(page).evaluate((el) => el.clientHeight);
      await transcript(page).evaluate((el, by) => (el.scrollTop -= by), height / 2);
      await settle(page);
      await expect(jump(page)).toHaveCount(0);
      await transcript(page).evaluate((el, by) => (el.scrollTop -= by), height);
      await expect(jump(page)).toHaveText("Jump to latest");
      await picture(page, `long-conversation-jump-${size.name}.png`);
      await jump(page).click();
      await expect.poll(() => below(page)).toBeLessThanOrEqual(1);
      await expect(jump(page)).toHaveCount(0);
      await expect(page.locator(`[data-message="row-${COUNT - 1}"]`)).toBeInViewport();
    });

    test(`F-752: content below a reader that grows past a screen with no scroll, as a page preview drawing, shows Jump to latest; shrinking back hides it`, async ({
      page,
    }) => {
      await longConversation(page);
      const height = await transcript(page).evaluate((el) => el.clientHeight);
      await transcript(page).evaluate((el, by) => (el.scrollTop -= by), height / 2);
      await settle(page);
      await expect(jump(page)).toHaveCount(0);
      await transcript(page).evaluate((el) => {
        const seen = { count: 0 };
        el.addEventListener("scroll", () => seen.count++);
        (window as unknown as { seenScrolls: typeof seen }).seenScrolls = seen;
      });
      const last = page.locator(`[data-message="row-${COUNT - 1}"]`);
      const grow = (by: number) =>
        last.evaluate((el, by) => (el.style.paddingBottom = `${by}px`), by);
      await grow(height);
      await settle(page);
      await expect(jump(page)).toHaveText("Jump to latest");
      await grow(0);
      await settle(page);
      await expect(jump(page)).toHaveCount(0);
      // Neither change was a scroll: only the content moved the end.
      expect(
        await page.evaluate(
          () => (window as unknown as { seenScrolls: { count: number } }).seenScrolls.count,
        ),
      ).toBe(0);
      // Following the end, content that grows is followed, with no way back shown.
      await transcript(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
      await settle(page);
      await grow(height * 2);
      await settle(page);
      await expect.poll(() => below(page)).toBeLessThanOrEqual(1);
      await expect(jump(page)).toHaveCount(0);
    });
  });
}
