// The chat's title pill (visual-language.md, section 8) with a task whose title is long enough to
// be cut: as wide as its words up to 480 px, and inside a narrow pane, between the header's two
// sides. The bot's name never shrinks.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const LONG =
  "Disk almost full on the media box: old container images, rotated logs and the transcode cache";

/** Otto's open task, renamed to a title longer than the pill can show. */
async function longTitle(page: Page) {
  await openFixture(page, `scene=main&${OTTO_DISK}`, "dark");
  await page.evaluate((title) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: never) => unknown): void };
      }
    ).clawtrateFixture;
    fixture.setState(((state: {
      tasksByBot: Record<string, Array<{ key: string; title: string }>>;
    }) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task) =>
          task.key === "agent:otto:disk-space" ? { ...task, title } : task,
        ),
      },
    })) as never);
  }, LONG);
  await expect(page.locator(".title-pill-task")).toHaveText(LONG);
}

/** Whether the task's title is cut, and the pill's and the header sides' boxes. */
const measure = (page: Page) =>
  page.locator(".conversation-header").evaluate((header) => {
    const box = (element: Element | null) => element!.getBoundingClientRect();
    const task = header.querySelector<HTMLElement>(".title-pill-task")!;
    const name = header.querySelector<HTMLElement>(".title-pill-name")!;
    const [start, end] = header.querySelectorAll(".header-side");
    return {
      cut: task.scrollWidth > task.clientWidth,
      nameCut: name.scrollWidth > name.clientWidth,
      pill: box(header.querySelector(".title-pill")).toJSON() as DOMRect,
      start: box(start!).toJSON() as DOMRect,
      end: box(end!).toJSON() as DOMRect,
    };
  });

test.describe("the title pill with a long task title, 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "1440")!,
      "dark",
    ),
  );

  test("is no wider than 480 px, and the title is cut with the bot's name whole", async ({
    page,
  }) => {
    await longTitle(page);
    const { cut, nameCut, pill } = await measure(page);
    expect(pill.width).toBeLessThanOrEqual(480);
    expect(cut).toBe(true);
    expect(nameCut).toBe(false);
    await picture(page, "title-pill-long-dark-1440.png");
  });
});

test.describe("the title pill with a long task title, 800", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "800")!,
      "dark",
    ),
  );

  test("stays inside the header between its two sides, and the title is cut", async ({ page }) => {
    await longTitle(page);
    const { cut, nameCut, pill, start, end } = await measure(page);
    expect(pill.left).toBeGreaterThanOrEqual(start.right);
    expect(pill.right).toBeLessThanOrEqual(end.left);
    expect(cut).toBe(true);
    expect(nameCut).toBe(false);
    await picture(page, "title-pill-long-dark-800.png");
  });
});
