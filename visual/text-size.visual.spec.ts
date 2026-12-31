import { test } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

test("#7450: clicking below a long question keeps the answer field in view", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 450 });
  await openFixture(page, `scene=run-question&host=mac&${OTTO_DISK}&access=admin&panel=closed`);
  await onEngine(page);
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const key = "agent:otto:disk-space";
      const chat = state.transcripts[key]!;
      const questions = chat.questions.map((card) => ({
        ...card,
        questions: card.questions.map((item) => ({
          ...item,
          options: Array.from({ length: 10 }, (_, index) => ({
            ...item.options[0]!,
            index,
            label: `The last ${index + 2} weeks`,
          })),
        })),
      }));
      return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, questions } } };
    });
  });
  await settle(page);
  const card = page.getByTestId("question-card");
  const field = card.locator("textarea");
  await expect(card.getByRole("heading")).toBeInViewport();
  await expect(field).not.toBeInViewport();
  const chat = page.getByTestId("transcript");
  await chat.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(field).toBeInViewport({ ratio: 1 });
  const top = await chat.evaluate((el) => el.scrollTop);
  await field.click();
  await settle(page);
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  expect(await chat.evaluate((el) => el.scrollTop)).toBeCloseTo(top, 0);
});

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`short windows, dark ${size.name}`, () => {
    test.use(contextFor(size));
    test("F-745: short windows keep the waiting question in view", async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: 450 });
      await openFixture(
        page,
        `scene=run-question&host=mac&zoom=2&${OTTO_DISK}&nojob=1&access=admin&panel=closed`,
      );
      await onEngine(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) => ({
              ...task,
              isMain: task.key === "agent:otto:disk-space",
            })),
          },
        }));
      });
      await expect(page.getByTestId("job-line")).toHaveCount(1);
      await settle(page);
      await expect(page).toHaveScreenshot(`short-window-dark-${size.name}.png`);
      const toggle = page.getByRole("button", { name: "1 more notice" });
      const job = page.getByTestId("job-line");
      const waiting = page.getByTestId("needs-you");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toHaveText("+1");
      await expect(job).toBeHidden();
      await expect(waiting).toBeVisible();
      await expect(waiting.locator(".shelf-text")).toHaveCSS("white-space", "nowrap");
      const conversation = await page.locator(".conversation").boundingBox();
      const transcript = await page.getByTestId("transcript").boundingBox();
      expect(transcript!.height).toBeGreaterThanOrEqual(conversation!.height / 2);
      const title = page.getByRole("heading", { name: "Which old backups should I keep?" });
      await expect(title).toBeInViewport({ ratio: 1 });
      const header = await page.locator(".conversation-header").boundingBox();
      expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);

      await toggle.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(job).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`short-window-open-dark-${size.name}.png`);
      await job.getByRole("button", { name: "Close" }).press("Escape");
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.click();
      await expect(job).toBeVisible();
      await page.setViewportSize({ width: size.width, height: 600 });
      await expect(toggle).toHaveCount(0);
      await expect(job).toBeVisible();
      await page.setViewportSize({ width: size.width, height: 450 });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(job).toBeHidden();
      if (!size.phone) {
        // A 1440 by 900 window zoomed to 200% has half as many CSS pixels on each axis.
        await page.setViewportSize({ width: 720, height: 450 });
        await settle(page);
        await expect(title).toBeInViewport({ ratio: 1 });
        const area = await page.locator(".conversation").boundingBox();
        const view = await page.getByTestId("transcript").boundingBox();
        expect(view!.height).toBeGreaterThanOrEqual(area!.height / 2);
      }
    });
  });
}
