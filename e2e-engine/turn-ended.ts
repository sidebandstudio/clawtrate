import { expect, type Page } from "@playwright/test";

/**
 * `bot`'s turn is over and the chat stands still. Until the turn is over, its message can be drawn
 * again. After it the working line fades, and as it goes the chat follows its end: all above comes
 * down by that line, and a press on its way there misses.
 */
export async function turnEnded(page: Page, bot: string): Promise<void> {
  await expect(page.getByRole("button", { name: `Stop ${bot}` })).toHaveCount(0);
  const transcript = page.getByTestId("transcript");
  await expect(transcript.locator(".status-line[data-leaving]")).toHaveCount(0);
  // At its start, or with no empty room left under its last message.
  await expect
    .poll(() =>
      transcript.evaluate(
        (el) =>
          el.scrollTop === 0 ||
          el.firstElementChild!.getBoundingClientRect().bottom >=
            el.getBoundingClientRect().bottom - 1,
      ),
    )
    .toBe(true);
}
