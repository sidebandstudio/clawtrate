// Inline code in a reply, at phone width: a span that fits on a line moves to the next line whole,
// never split at its hyphen, with the "." after it; one longer than the line wraps inside the
// reply. The rule is the chat's shared one (keepCodeWhole in packages/ui/src/Markdown.tsx).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const PHONE = SIZES.find((size) => size.phone)!;
const KEY = "agent:otto:disk-space";
const SPAN = "transcode-cache.old";
const LONG = "transcode-cache-from-the-second-weekend-of-unpacking-boxes-in-the-kitchen.old";
// Lead-ins of every length from one word to a line and more, so in some paragraph the span comes
// near the line's end.
const WORDS = "Delete the old folder once the new cache has filled up again tonight".split(" ");
const LEADS = WORDS.map((_, at) => WORDS.slice(0, at + 1).join(" "));

/** A reply from Otto with `text`, after what the transcript holds. */
async function reply(page: Page, text: string) {
  await page.evaluate(
    ({ key, text }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: Record<string, unknown>) => unknown): void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const transcripts = state.transcripts as Record<string, { items: unknown[] }>;
        const transcript = transcripts[key]!;
        const item = {
          id: "h-inline-code:1",
          role: "assistant",
          timestamp: Date.now(),
          model: null,
          blocks: [{ kind: "text", text }],
        };
        return {
          ...state,
          transcripts: {
            ...transcripts,
            [key]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { key: KEY, text },
  );
}

test.describe("inline code in a reply at phone width", () => {
  test.use(contextFor(PHONE));

  test("a span that fits moves to the next line whole, never split at its hyphen", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await reply(page, LEADS.map((lead) => `${lead} \`${SPAN}\`.`).join("\n\n"));
    const answer = page.locator(".md").filter({ hasText: `${LEADS.at(-1)} ${SPAN}.` });
    await expect(answer).toBeVisible();
    const seen = await answer.evaluate((md) =>
      [...md.querySelectorAll("p")].map((p) => {
        const code = p.querySelector("code")!;
        const run = code.parentElement!.getBoundingClientRect();
        const para = p.getBoundingClientRect();
        return {
          lines: code.getClientRects().length,
          // The "." after it stays on its line.
          withDot: code.parentElement!.textContent === `${code.textContent}.`,
          startsLine: Math.abs(run.left - para.left) < 1 && run.top > para.top + 1,
        };
      }),
    );
    expect(seen).toHaveLength(LEADS.length);
    for (const each of seen) expect(each).toMatchObject({ lines: 1, withDot: true });
    // In at least one, the span didn't fit after its lead-in and moved to the next line whole.
    expect(seen.some((each) => each.startsLine)).toBe(true);
  });

  test("a span longer than the line wraps, and stays inside the reply", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await reply(page, `Then remove \`${LONG}\` as well.`);
    const answer = page.locator(".md").filter({ hasText: LONG });
    await expect(answer).toBeVisible();
    const seen = await answer.evaluate((md) => {
      const code = md.querySelector("code")!;
      const box = md.getBoundingClientRect();
      const rects = [...code.getClientRects()];
      return {
        lines: rects.length,
        inside: rects.every((rect) => rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5),
      };
    });
    expect(seen.lines).toBeGreaterThan(1);
    expect(seen.inside).toBe(true);
  });
});
