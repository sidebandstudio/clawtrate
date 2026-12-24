// A message that can't be drawn stays its own (#1408): it shows as the text it is, says so under it
// and can still be copied, and the rest of the chat goes on. A request's card says who waits.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NOTE = "Couldn't show this message's formatting, so this is its plain text.";
const TEXT =
  "**Nothing alarming** that I can see. Two folders to look at:\n\n- `/srv/backups`\n- `/var/log`";

const open = (page: Page) =>
  openFixture(page, `scene=message-actions&${OTTO_DISK}&panel=closed`, "dark");

/** The first message of `role` with Otto, now `text`, with what is in `change`. */
const messageIs = (
  page: Page,
  role: "user" | "assistant",
  text: string,
  change: Record<string, unknown>,
) =>
  page.evaluate(
    ({ role, text, change }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(next: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => {
        const task = "agent:otto:disk-space";
        const transcript = state.transcripts[task]!;
        const first = transcript.items.find((item) => item.role === role);
        const items = transcript.items.map((item) =>
          item === first
            ? {
                ...item,
                ...change,
                blocks: item.blocks.map((block) =>
                  block.kind === "text" ? { ...block, text } : block,
                ),
              }
            : item,
        );
        return {
          ...state,
          transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
        };
      });
    },
    { role, text, change },
  );
const answerIs = (page: Page, text: string, change: Record<string, unknown> = {}) =>
  messageIs(page, "assistant", text, change);
const questionIs = (page: Page, text: string) => messageIs(page, "user", text, {});

const turn = (page: Page) =>
  page.getByTestId("transcript-turn").filter({ has: page.getByTestId("message-plain") });

for (const size of [WIDE, PHONE])
  test.describe(`a message that can't be drawn ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1408: a message that can't be drawn shows its plain text and says so, the chat around it as it was", async ({
      page,
    }) => {
      await open(page);
      const turns = await page.getByTestId("transcript-turn").count();
      // A brief the reply can't be drawn from.
      await answerIs(page, TEXT, { routineBrief: {} });
      await expect(turn(page).getByTestId("message-plain")).toHaveText(NOTE);
      await expect(turn(page).locator(".bubble")).toHaveText(TEXT);
      await expect(page.getByTestId("transcript-turn")).toHaveCount(turns);
      // At the same left edge as the words of every other answer.
      const edge = (words: Locator) =>
        words.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects()[0]!.left;
        });
      const other = await edge(
        page.locator('.msg[data-role="assistant"] .bubble > .md > p:first-child').last(),
      );
      expect(await edge(turn(page).locator(".md-plain"))).toBeCloseTo(other, 0);
      expect(await edge(turn(page).getByTestId("message-plain"))).toBeCloseTo(other, 0);
      await expect(page.getByTestId("composer-input")).toBeEditable();
      await turn(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`message-not-drawn-dark-${size.name}.png`);
    });

    test("#1408: an approval card that can't be drawn says the bot waits, and Try again draws it", async ({
      page,
    }) => {
      await openFixture(page, "scene=approval-pending&panel=closed", "dark");
      await expect(page.getByTestId("approval-card")).toBeVisible();
      await page.evaluate(() => {
        const shared = window as unknown as {
          clawtrateFixture: { setState(next: (state: ClawtrateState) => ClawtrateState): void };
          cardFails: boolean;
        };
        shared.cardFails = true;
        // Read by the card alone.
        const failing = <T extends object>(card: T): T =>
          Object.defineProperty({ ...card }, "expiresAt", {
            get: () => {
              if (shared.cardFails) throw new Error("can't be read");
              return null;
            },
          });
        shared.clawtrateFixture.setState((state) => ({
          ...state,
          transcripts: Object.fromEntries(
            Object.entries(state.transcripts).map(([key, transcript]) => [
              key,
              { ...transcript, approvals: transcript.approvals.map(failing) },
            ]),
          ),
        }));
      });
      const asked = page.getByTestId("request-not-drawn");
      await expect(asked.getByRole("alert")).toContainText("needs your approval");
      await expect(asked.getByRole("alert")).toContainText("Couldn't show this part");
      await expect(page.getByTestId("composer-input")).toBeEditable();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`request-not-drawn-dark-${size.name}.png`);
      const again = asked.getByRole("button", { name: "Try again" });
      await again.click();
      await expect(again).toBeVisible();
      await page.evaluate(() => {
        (window as unknown as { cardFails: boolean }).cardFails = false;
      });
      await again.click();
      await expect(page.getByTestId("approval-card")).toBeFocused();
      await expect(asked).toHaveCount(0);
    });
  });

test.describe("what a message that can't be drawn still does", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("#1408: Copy text on a message that can't be drawn copies it as it was written", async ({
    page,
  }) => {
    await open(page);
    await answerIs(page, TEXT, { routineBrief: {} });
    await turn(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await turn(page).locator(".bubble").hover();
    await turn(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(TEXT);
  });

  test("#1408: twenty lines of code quoted with Ask about this show as the quote they are", async ({
    page,
  }) => {
    await open(page);
    const code = Array.from(
      { length: 20 },
      () => "> int copy(char **to, char **from, char *last);",
    );
    await questionIs(page, ['> Quoting "copy.c", lines 1–20:', ...code, "", "Why?"].join("\n"));
    await expect(page.getByTestId("sent-quote")).toHaveCount(1);
    await expect(page.getByTestId("sent-quote")).toContainText("char **from");
    await expect(page.getByTestId("message-plain")).toHaveCount(0);
  });

  test("#1408: a reply nested too deep to draw says it is shown as its plain text", async ({
    page,
  }) => {
    await open(page);
    await answerIs(page, `${"> ".repeat(500)}deep`);
    await expect(turn(page).getByTestId("message-plain")).toHaveText(NOTE);
    await expect(turn(page).locator(".bubble")).toContainText("deep");
  });
});
