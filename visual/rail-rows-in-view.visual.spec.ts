// A rail row's "…" takes the place of its dot instead of being drawn under it, and the open bot's
// task block shows its rows whole: a row brought into view never sits half under the "Tasks"
// heading, a focused row's ring is whole, and at phone width the list plainly goes on below.
// Settled, closed, stays whole at the block's foot: while the tasks overflow, with the tasks
// scrolling and fading above it, to the list's end; when they fit, it waits there under them.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";

const OTTO = "scene=rail-write&bot=otto&task=agent:otto:disk-space";
const block = (page: Page) => page.locator(".rail-tasks");
const tasks = (page: Page) => page.getByRole("list", { name: "Otto's tasks" });
const taskItem = (page: Page, title: string) =>
  tasks(page)
    .locator(":scope > li")
    .filter({ has: page.getByTestId("task").filter({ hasText: title }) });
const botItem = (page: Page, name: string) =>
  page.locator(".bot-group").filter({ has: page.getByTestId("bot").filter({ hasText: name }) });

/** The task block's own entrance is over, so no box is read through its moving transform. */
async function settled(page: Page): Promise<void> {
  for (const moving of await page.locator(".rail-tasks, .rail-tasks > .task-list > li").all())
    await moving.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
}

/**
 * The block's rows as they show: every row whose box reaches below the heading starts at or below
 * it, and the focused row's ring sits inside what the block shows, on all four sides.
 */
const shown = (page: Page) =>
  block(page).evaluate((element) => {
    const view = element.getBoundingClientRect();
    const head = element.querySelector(".rail-tasks-head")!.getBoundingClientRect();
    const inner = {
      left: view.left + element.clientLeft,
      right: view.left + element.clientLeft + element.clientWidth,
      top: head.bottom,
      bottom: view.top + element.clientTop + element.clientHeight,
    };
    const cut = [...element.querySelectorAll<HTMLElement>(".task")]
      .map((row) => ({ row, box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > inner.top + 0.5 && box.top < inner.top - 0.5)
      .map(({ row }) => row.textContent);
    const focused = document.activeElement as HTMLElement | null;
    let ring = null;
    if (focused && element.contains(focused)) {
      const style = getComputedStyle(focused);
      const reach = Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth));
      const box = focused.getBoundingClientRect();
      ring = {
        left: box.left - reach >= inner.left - 0.5,
        right: box.right + reach <= inner.right + 0.5,
        top: box.top - reach >= inner.top - 0.5,
        bottom: box.bottom + reach <= inner.bottom + 0.5,
      };
    }
    return { cut, ring, scrollTop: element.scrollTop };
  });

/** The task block's fade, as the stylesheet draws it: how deep, and how far above the foot it ends. */
const fade = (page: Page) =>
  block(page).evaluate((element) => {
    const style = getComputedStyle(element);
    const px = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
    return {
      depth: px("--task-block-fade"),
      endsAt: px("--task-block-foot"),
    };
  });

/**
 * Settled against the block, as drawn: its box and the block's visible box under the heading,
 * where its own place in the list is, the room it holds at the foot, and what is drawn at points
 * across it (the rows passing under it must not show through).
 */
const foot = (page: Page) =>
  block(page).evaluate((element) => {
    const view = element.getBoundingClientRect();
    const head = element.querySelector(".rail-tasks-head")!.getBoundingClientRect();
    const group = element.querySelector<HTMLElement>(":scope > .task-list > .archived-group")!;
    const box = group.getBoundingClientRect();
    const before = group.previousElementSibling!.getBoundingClientRect();
    const bottom = view.top + element.clientTop + element.clientHeight;
    const style = getComputedStyle(group);
    const atPoints = [box.left + 12, box.left + box.width / 2, box.right - 12].map((x) => {
      const hit = document.elementFromPoint(x, box.top + box.height / 2);
      return hit !== null && group.contains(hit);
    });
    return {
      top: Math.round(box.top),
      bottom: Math.round(box.bottom),
      inside: box.top >= head.bottom - 0.5 && box.bottom <= bottom + 0.5,
      atFoot: Math.abs(box.bottom - bottom) <= 1,
      /** Above the block's own end room, at its foot, as when the tasks fit. */
      atEnd:
        Math.abs(box.bottom - (bottom - parseFloat(getComputedStyle(element).paddingBottom))) <= 2,
      afterLast: Math.abs(box.top - parseFloat(style.marginTop) - before.bottom) <= 1,
      /** How far under the last row it starts. */
      underLast: Math.round(box.top - before.bottom),
      covers: atPoints.every(Boolean),
      room: Math.round(box.height + (parseFloat(style.marginTop) || 0)),
      more: element.hasAttribute("data-more-below"),
      scrollTop: element.scrollTop,
    };
  });

/** Settled held at the foot: the checks at one width. */
function settledAtTheFoot(size: (typeof SIZES)[number], toTasks?: (page: Page) => Promise<void>) {
  test.describe(`F-769: Settled at the task block's foot, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("with more tasks than the block shows, Settled is whole at its foot, at rest and scrolled, covering the rows under it, and at the list's end", async ({
      page,
    }) => {
      await openFixture(page, OTTO, "dark");
      await toTasks?.(page);
      await settled(page);
      expect(
        await block(page).evaluate((element) => element.scrollHeight > element.clientHeight),
      ).toBe(true);
      const rest = await foot(page);
      expect(rest).toMatchObject({ inside: true, atFoot: true, covers: true, more: true });
      // The fade ends just above it.
      expect(await fade(page)).toEqual({ depth: 20, endsAt: rest.room });
      // Scrolled, and not yet at the end: still whole at the foot, the rows under it covered.
      const max = await block(page).evaluate(
        (element) => element.scrollHeight - element.clientHeight,
      );
      if (max > 60) {
        await block(page).evaluate((element) => element.scrollBy({ top: 30 }));
        await expect.poll(async () => (await foot(page)).scrollTop).toBeGreaterThan(0);
        const scrolled = await foot(page);
        expect(scrolled.more).toBe(true);
        expect(scrolled).toMatchObject({ inside: true, atFoot: true, covers: true });
      }
      // At the end: still at the foot, the room that ends the list on a row boundary above it, and
      // nothing fades.
      await block(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
      await expect.poll(async () => (await foot(page)).more).toBe(false);
      expect(await foot(page)).toMatchObject({ inside: true, atFoot: true });
    });

    test("opened, its first settled rows come into view; closed, it is back at the foot", async ({
      page,
    }) => {
      await openFixture(page, OTTO, "dark");
      await toTasks?.(page);
      await settled(page);
      const toggle = page.getByRole("button", { name: "Settled", exact: true });
      await toggle.click();
      const first = page.getByTestId("archived-task").first();
      await expect(first).toBeVisible();
      const inView = await block(page).evaluate((element) => {
        const view = element.getBoundingClientRect();
        const head = element.querySelector(".rail-tasks-head")!.getBoundingClientRect();
        const row = element.querySelector(".archived-task")!.getBoundingClientRect();
        return row.top >= head.bottom - 0.5 && row.bottom <= view.bottom + 0.5;
      });
      expect(inView).toBe(true);
      // Open, it scrolls with the rest: in its own place in the list.
      expect((await foot(page)).afterLast).toBe(true);
      await toggle.click();
      await expect(page.getByTestId("archived-task")).toHaveCount(0);
      await block(page).evaluate((element) => element.scrollTo({ top: 0 }));
      await expect.poll(async () => (await foot(page)).atFoot).toBe(true);
    });

    test("ArrowDown from the last task lands on Settled, and no row brought into view by key is under it or its fade", async ({
      page,
    }) => {
      await openFixture(page, OTTO, "dark");
      await toTasks?.(page);
      await settled(page);
      // The tasks' rows, Settled's own left out, from the first, as focus reaches them.
      const rows = tasks(page).locator(":scope > li:not(.archived-group) > .task");
      await rows.first().focus();
      const count = await rows.count();
      for (let step = 1; step < count; step += 1) {
        // Where the next row is before the key, and whether it is clear of the foot and the fade.
        const clear = await block(page).evaluate((element, index) => {
          const rows = element.querySelectorAll(
            ":scope > .task-list > li:not(.archived-group) > .task",
          );
          const next = rows[index]!.getBoundingClientRect();
          const group = element.querySelector(":scope > .task-list > .archived-group")!;
          const limit =
            group.getBoundingClientRect().top -
            (parseFloat(getComputedStyle(element).getPropertyValue("--task-block-fade")) || 0);
          return next.bottom <= limit + 0.5;
        }, step);
        const before = (await foot(page)).scrollTop;
        await page.keyboard.press("ArrowDown");
        await expect(rows.nth(step)).toBeFocused();
        // Read once the block has said whether more is below (it marks that as it scrolls).
        const look = () =>
          block(page).evaluate((element) => {
            const row = (document.activeElement as HTMLElement).getBoundingClientRect();
            const group = element.querySelector(":scope > .task-list > .archived-group")!;
            const held = group.getBoundingClientRect().top;
            const depth =
              parseFloat(getComputedStyle(element).getPropertyValue("--task-block-fade")) || 0;
            return {
              clearOfFoot: row.bottom <= held + 0.5,
              clearOfFade:
                !element.hasAttribute("data-more-below") || row.bottom <= held - depth + 0.5,
              scrollTop: element.scrollTop,
            };
          });
        await expect
          .poll(async () => {
            const { clearOfFoot, clearOfFade } = await look();
            return { clearOfFoot, clearOfFade };
          }, `row ${step}`)
          .toEqual({ clearOfFoot: true, clearOfFade: true });
        const now = await look();
        // A row already clear is not scrolled to.
        if (clear) expect(now.scrollTop, `row ${step}`).toBe(before);
      }
      await page.keyboard.press("ArrowDown");
      await expect(page.getByRole("button", { name: "Settled", exact: true })).toBeFocused();
      expect(await foot(page)).toMatchObject({ inside: true });
    });
  });
}

// At 1440 the block has room for Otto's first rows: all fifteen overflow it.
settledAtTheFoot(
  SIZES.find((size) => size.width === 1440)!,
  async (page) => {
    await tasks(page).getByRole("button", { name: "Show all 15" }).click();
    await block(page).evaluate((element) => element.scrollTo({ top: 0 }));
  },
);
settledAtTheFoot(
  SIZES.find((size) => size.phone)!,
  async (page) => {
    await page.getByRole("button", { name: "Back to bots" }).click();
  },
);

test.describe("F-769: Settled under a short list", () => {
  test.use(contextFor({ name: "tall", width: 1440, height: 1500 }, "dark"));

  test("when the tasks fit, Settled waits at the block's foot, not straight after them, and is read last", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await settled(page);
    expect(
      await block(page).evaluate((element) => element.scrollHeight > element.clientHeight),
    ).toBe(false);
    const short = await foot(page);
    expect(short).toMatchObject({ atEnd: true, more: false });
    // Not straight after the last row: room for more rows between.
    expect(short.underLast).toBeGreaterThan(40);
    // Last in what is read, as before: the list's last item, its button the list's last.
    await expect(tasks(page).locator(":scope > li").last()).toHaveAttribute(
      "data-testid",
      "archived-group",
    );
    await expect(tasks(page).getByRole("button").last()).toHaveAccessibleName(/^Settled/);
  });
});

test.describe("rail rows at 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.width === 1440)!,
      "dark",
    ),
  );

  test("F-768: a task row's and a bot row's '…' takes the place of their dot while it shows, by hover, by focus and with its menu open", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await settled(page);
    const task = taskItem(page, "Weekly backup check");
    const taskDot = task.locator(".unread-dot");
    const taskMore = task.locator(".row-more");
    await expect(taskDot).toBeVisible();
    await expect(taskMore).toBeHidden();
    // Hovered: the "…", and no dot under it; the row still says unread.
    await task.hover();
    await expect(taskMore).toBeVisible();
    await expect(taskDot).toBeHidden();
    await expect(task.getByTestId("task")).toHaveAccessibleName(/unread/);
    await page.mouse.move(700, 450);
    await expect(taskDot).toBeVisible();
    await expect(taskMore).toBeHidden();
    // Focused from the keyboard: the same.
    await task.getByTestId("task").focus();
    await expect(taskMore).toBeVisible();
    await expect(taskDot).toBeHidden();
    // Its menu open: the "…" stays in place of the dot.
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(taskMore).toBeVisible();
    await expect(taskDot).toBeHidden();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Search" }).first().focus();
    await expect(taskDot).toBeVisible();

    const bot = botItem(page, "Juniper");
    const botDot = bot.locator(".bot-line > .unread-dot");
    const botMore = bot.locator(".row-more");
    await expect(botDot).toBeVisible();
    await bot.hover();
    await expect(botMore).toBeVisible();
    await expect(botDot).toBeHidden();
    await page.mouse.move(700, 450);
    await expect(botDot).toBeVisible();
    await bot.getByTestId("bot").focus();
    await expect(botMore).toBeVisible();
    await expect(botDot).toBeHidden();
  });

  test("F-767: keying through the task block, opening Settled and settling a task leave every row showing whole, with the focused row's ring whole", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await settled(page);
    // Onto the open task from its bot, then down to the end of the block and back.
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Otto\b/ })
      .focus();
    await page.keyboard.press("ArrowRight");
    await expect(tasks(page).getByTestId("task").nth(1)).toBeFocused();
    await settled(page);
    expect(await shown(page)).toMatchObject({
      cut: [],
      ring: { left: true, right: true, top: true, bottom: true },
    });
    for (const key of ["End", ...Array<string>(7).fill("ArrowUp")]) {
      await page.keyboard.press(key);
      const now = await shown(page);
      expect(now.cut, `after ${key}`).toEqual([]);
      expect(now.ring, `after ${key}`).toEqual({
        left: true,
        right: true,
        top: true,
        bottom: true,
      });
    }
    // The first row focused: its ring is whole under the heading.
    await expect(tasks(page).getByTestId("task").first()).toBeFocused();

    // Settled opened: it comes into view, and the row left at the top is whole.
    await page.getByRole("button", { name: "Settled", exact: true }).click();
    await expect(page.getByTestId("archived-task").first()).toBeVisible();
    expect((await shown(page)).cut).toEqual([]);
    await page.getByRole("button", { name: "Settled", exact: true }).click();

    // A task settled from a row in view: the rows close up where they are, with none cut.
    const before = (await shown(page)).scrollTop;
    await tasks(page)
      .getByRole("button", { name: /^Settle Router firmware/ })
      .click();
    await expect(
      tasks(page).getByTestId("task").filter({ hasText: "Router firmware" }),
    ).toHaveCount(0);
    const after = await shown(page);
    expect(after.cut).toEqual([]);
    expect(after.scrollTop).toBe(before);
  });
});

test.describe("rail rows being renamed at 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.width === 1440)!,
      "dark",
    ),
  );

  test("F-768: a bot row and a task row being renamed show no '…', focused or hovered", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&access=admin&bot=otto&task=agent:otto:disk-space", "dark");
    await settled(page);
    // The bot's name as a field: no "…" beside it, by focus or by hover.
    const otto = page.getByTestId("bot").filter({ has: page.getByText("Otto", { exact: true }) });
    await otto.locator(".bot-name").dblclick();
    const botField = page.getByRole("textbox", { name: "Rename Otto" });
    await expect(botField).toBeFocused();
    const ottoItem = page.locator(".bot-group").filter({ has: botField });
    await expect(ottoItem.locator(".row-more")).toBeHidden();
    await botField.hover();
    await expect(ottoItem.locator(".row-more")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(botField).toHaveCount(0);

    // A task's name as a field: the same.
    await page.mouse.move(700, 450);
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).dblclick();
    const taskField = page.getByRole("textbox", { name: "Rename Weekly backup check" });
    await expect(taskField).toBeFocused();
    const taskItem = tasks(page).locator(":scope > li").filter({ has: taskField });
    await taskField.hover();
    await expect(taskItem.locator(".row-more")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More for Weekly backup check" })).toBeHidden();
    await page.keyboard.press("Escape");
  });
});

test.describe("rail rows at phone width", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.phone)!,
      "dark",
    ),
  );

  const centre = async (locator: Locator) => {
    const box = (await locator.boundingBox())!;
    return box.y + box.height / 2;
  };

  test("F-768: a bot row's '…' is centred on its row, as a task row's is", async ({ page }) => {
    await openFixture(page, OTTO, "dark");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await settled(page);
    for (const name of ["Otto", "Juniper", "Pip"]) {
      const bot = botItem(page, name);
      expect(
        Math.abs((await centre(bot.locator(".row-more"))) - (await centre(bot.getByTestId("bot")))),
      ).toBeLessThanOrEqual(1);
    }
    const task = taskItem(page, "Disk almost full");
    expect(
      Math.abs(
        (await centre(task.locator(".row-more"))) - (await centre(task.getByTestId("task"))),
      ),
    ).toBeLessThanOrEqual(1);
  });

  test("F-767: a task list longer than its block fades at its foot instead of cutting a row, and stops fading at its end", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await settled(page);
    const scrolls = await block(page).evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    );
    expect(scrolls).toBe(true);
    await expect(block(page)).toHaveAttribute("data-more-below", "");
    // Half a row at most, ending just above Settled held at the foot: the last task shown is
    // still read, only its lower edge trails off, and Settled never does.
    expect(await fade(page)).toEqual({ depth: 20, endsAt: (await foot(page)).room });
    await block(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect(block(page)).not.toHaveAttribute("data-more-below");
    expect(await block(page).evaluate((element) => getComputedStyle(element).maskImage)).toBe(
      "none",
    );
  });
});
