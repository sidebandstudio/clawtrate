// The chat's title pill (visual-language.md, section 8) with a task whose title is long enough to
// be cut: as wide as its words up to 480 px, and inside a narrow pane, between the header's two
// sides. The task title gives way before the bot's name.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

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
      nameRight: box(name).right,
      pill: box(header.querySelector(".title-pill")).toJSON() as DOMRect,
      start: box(start!).toJSON() as DOMRect,
      end: box(end!).toJSON() as DOMRect,
    };
  });

for (const size of SIZES) {
  test.describe(`the chat title at ${size.width}`, () => {
    test.use(contextFor(size));
    for (const panel of ["closed", "open"]) {
      test(`#3570: a long bot name ends inside the pill between the controls with Work ${panel}`, async ({
        page,
      }) => {
        await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
        await page.clock.pauseAt(NOW);
        await page.goto(`/?scene=main&${OTTO_DISK}&panel=${panel}&theme=dark`);
        const pill = page.locator(".conversation-header .title-pill");
        await expect(pill.locator(".title-pill-name")).toHaveText("Otto");
        await page.evaluate(() => document.fonts.ready);
        const task = await pill.locator(".title-pill-task").textContent();
        expect((await measure(page)).nameCut).toBe(false);
        await expect(pill).toHaveAttribute("title", task!);
        for (const name of ["W".repeat(40), "天気".repeat(40)]) {
          await page.evaluate((name) => {
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((s) => ({
              ...s,
              bots: s.bots.map((bot) => (bot.id === "otto" ? { ...bot, name } : bot)),
            }));
          }, name);
          const label = pill.locator(".title-pill-name");
          await expect(label).toHaveText(name);
          await expect(pill).toHaveAttribute("aria-label", new RegExp(`^${name},`));
          const { start, end, pill: box, nameCut, nameRight } = await measure(page);
          expect(box.left).toBeGreaterThanOrEqual(start.right);
          expect(box.right).toBeLessThan(end.left);
          expect(nameRight).toBeLessThanOrEqual(box.right);
          expect(nameCut).toBe(true);
          await expect(pill).toHaveAttribute("title", `${name} · ${task}`);
          await expect(label).toHaveCSS("text-overflow", "ellipsis");
        }
      });
    }
  });
}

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

/**
 * The transcript's fade under the pill, read from its computed mask: where it is fully transparent
 * and where fully opaque, in px from the transcript's top; with the pill's box, its shadow's reach,
 * the first message's top and a long message's place, all from the same top.
 */
const fadeUnderPill = (page: Page) =>
  page.getByTestId("transcript").evaluate((scroller) => {
    const style = getComputedStyle(scroller);
    const mask = style.maskImage || style.webkitMaskImage;
    const stops = [...mask.matchAll(/(rgba?\([^)]*\))\s+([\d.]+)px/g)].map(([, color, at]) => ({
      alpha: color!.startsWith("rgba(") ? Number(/,\s*([\d.]+)\)$/.exec(color!)![1]) : 1,
      at: Number(at),
    }));
    const top = scroller.getBoundingClientRect().top;
    const pill = document.querySelector<HTMLElement>(".title-pill")!;
    const box = pill.getBoundingClientRect();
    // The shadow's reach under the pill: its offset and blur, the widest of its layers.
    const reach = Math.max(
      0,
      ...[
        ...getComputedStyle(pill).boxShadow.matchAll(/(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px/g),
      ].map(([, , y, blur]) => Number(y) + Number(blur)),
    );
    const first = scroller.querySelector(".transcript-inner > *")?.getBoundingClientRect();
    return {
      clearTo: Math.max(...stops.filter((stop) => stop.alpha === 0).map((stop) => stop.at)),
      wholeFrom: Math.min(...stops.filter((stop) => stop.alpha === 1).map((stop) => stop.at)),
      pillTop: box.top - top,
      pillBottom: box.bottom - top,
      shadowTo: box.bottom - top + reach,
      firstTop: first ? first.top - top + scroller.scrollTop : null,
      scrolled: scroller.scrollTop,
    };
  });

for (const size of [
  SIZES.find((each) => each.name === "1440")!,
  SIZES.find((each) => each.phone)!,
]) {
  test.describe(`the transcript's top under the pill, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("a message scrolled under the pill is gone through the pill's lower edge, fades in under it, and the first line of the chat is whole", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`, "dark");
      // At the chat's top, before any scroll: the first line starts where the text is whole.
      const scroller = page.getByTestId("transcript");
      await scroller.evaluate((element) => (element.scrollTop = 0));
      const atTop = await fadeUnderPill(page);
      expect(atTop.scrolled).toBe(0);
      expect(atTop.firstTop).not.toBeNull();
      expect(atTop.firstTop!).toBeGreaterThanOrEqual(atTop.wholeFrom);
      // Scrolled so messages run under the pill.
      await scroller.evaluate((element) => (element.scrollTop = element.scrollHeight / 2));
      await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      const under = await fadeUnderPill(page);
      // The fade spans the pill's area: nothing shows from the top through the pill's lower edge.
      expect(under.clearTo).toBeGreaterThanOrEqual(under.pillBottom);
      expect(under.pillTop).toBeGreaterThan(0);
      // It fades in under the pill, never as a hard edge, and is whole soon after.
      expect(under.wholeFrom - under.clearTo).toBeGreaterThanOrEqual(24);
      // The pill's shadow ends inside the fade, where the text is still faint: no line over it.
      expect(under.shadowTo).toBeLessThan(under.wholeFrom);
    });
  });

  test.describe(`the title pill's height, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("the pill is as tall in the chat as over a file read in the whole window", async ({
      page,
    }) => {
      const tall = size.phone ? 40 : 36;
      const height = (pill: ReturnType<Page["locator"]>) =>
        pill.evaluate((element) => element.getBoundingClientRect().height);
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`, "dark");
      expect(await height(page.locator(".conversation-header .title-pill"))).toBe(tall);
      // The same pill in the reading view's bar, outside the chat.
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
      const row = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText("disk_sizes.py", { exact: true }) })
        .locator(".bot-file-open");
      await row.scrollIntoViewIfNeeded();
      await row.click();
      await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-state", "content");
      await page.getByTestId("artifact-wide").click();
      await expect(page.getByTestId("reading-bar")).toBeVisible();
      expect(await height(page.getByTestId("reading-pill"))).toBe(tall);
    });
  });
}
