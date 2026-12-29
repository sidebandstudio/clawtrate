// A task found in Search dragged onto a chat (packages/ui/src/search/SearchPalette.tsx): Search
// fades out of the way as the drag begins, the chat's composer takes the task as the same chip a
// sidebar row's drag made, and Search closes. Let go anywhere else, or cancelled, nothing is added
// and Search is back as it was. Only on the desktop layout, with a pointer. The browser's own drag
// throughout: a press on the row, a move that starts the drag, a move over the composer, a release.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { sent } from "./apps-helpers.ts";
import { contextFor, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";
import { onEngine } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const CHAT = `scene=composer&${OTTO_DISK}&panel=closed&search=on`;
/** Another bot's task: the open bot is Otto, whose sidebar lists only its own. */
const TASK = "Heat pump vs. gas furnace";

const palette = (page: Page) => page.getByTestId("search-palette");
const field = (page: Page) => palette(page).getByRole("combobox", { name: "Search" });
const results = (page: Page) => palette(page).getByTestId("search-option");
const result = (page: Page, title: string) =>
  palette(page).locator('[data-kind="task"]').filter({ hasText: title });
const composer = (page: Page) => page.getByTestId("composer-input");
const box = (page: Page) => page.locator(".composer-box");
const chip = (page: Page) => page.getByTestId("thread-chip");

async function search(page: Page, text: string, query = CHAT) {
  await openFixture(page, query);
  await composer(page).click();
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(results(page).first()).toBeVisible();
}

/** Over the list of bots, which takes no chat; the open chat takes one anywhere over it. */
const NOWHERE = { x: 120, y: 700 };

const centre = async (target: Locator) => {
  const at = (await target.boundingBox())!;
  return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
};

/** Press on the row and move far enough for the browser to start its drag; Search steps aside. */
async function startDrag(page: Page, row: Locator) {
  const from = await centre(row);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 12, from.y + 12, { steps: 3 });
  await expect(palette(page)).toHaveAttribute("data-aside", "");
}

/** Over the composer: the browser enters it on one move and drags over it on the next. */
async function overComposer(page: Page) {
  const to = await centre(box(page));
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.move(to.x + 4, to.y, { steps: 2 });
  await expect(box(page)).toHaveAttribute("data-drop", "thread");
}

/** Over the composer, then let go there. */
async function dropOnComposer(page: Page) {
  await overComposer(page);
  await page.mouse.up();
}

/** What Search shows: the words typed and every result's name. */
const shown = async (page: Page) => ({
  words: await field(page).inputValue(),
  rows: await results(page).evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("aria-label")),
  ),
});

/** Typing goes on where it left off: the next letter lands after the words, and the results follow. */
async function typingGoesOn(page: Page) {
  await page.keyboard.type("p");
  await expect(field(page)).toHaveValue("heat pump");
  await expect(result(page, TASK).locator("b")).toHaveText("Heat pump");
}

/** From now on, what starts to move in Search: each transition's property, each animation's name. */
const watchMotion = (page: Page) =>
  palette(page).evaluate((layer: HTMLElement) => {
    const seen: string[] = [];
    (window as unknown as { searchMotion: string[] }).searchMotion = seen;
    layer.addEventListener("transitionrun", (event) => seen.push(event.propertyName));
    layer.addEventListener("animationstart", (event) =>
      seen.push(`animation ${event.animationName}`),
    );
  });
const motion = (page: Page) =>
  page.evaluate(() => (window as unknown as { searchMotion: string[] }).searchMotion);

test.describe("on the desktop layout", () => {
  test.use(contextFor(WIDE));

  test("another bot's task dropped on the composer is its chip, Search closes, and the composer keeps focus", async ({
    page,
  }) => {
    await search(page, "heat");
    await startDrag(page, result(page, TASK));
    // Search lets the pointer through to the chat behind it.
    await expect(palette(page)).toHaveCSS("pointer-events", "none");
    await dropOnComposer(page);
    await expect(chip(page)).toHaveText(TASK);
    await expect(palette(page)).toHaveCount(0);
    await expect(box(page)).not.toHaveAttribute("data-drop");
    await expect(composer(page)).toBeFocused();
    await page.keyboard.type("Typed after the drop");
    await expect(composer(page)).toHaveValue("Typed after the drop");
  });

  test("let go where nothing takes it, nothing is added and Search is back with the same words and results", async ({
    page,
  }) => {
    await search(page, "heat pum");
    const before = await shown(page);
    await startDrag(page, result(page, TASK));
    await page.mouse.move(NOWHERE.x, NOWHERE.y, { steps: 6 });
    await page.mouse.up();
    await expect(palette(page)).not.toHaveAttribute("data-aside");
    await expect(palette(page)).toHaveCSS("opacity", "1");
    await expect(field(page)).toBeFocused();
    expect(await shown(page)).toEqual(before);
    await expect(chip(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue("");
    await typingGoesOn(page);
    // And it can be dragged again.
    await startDrag(page, result(page, TASK));
    await dropOnComposer(page);
    await expect(chip(page)).toHaveText(TASK);
  });

  for (const how of ["taken by the composer", "let go where nothing takes it"])
    test(`#7075: Search stepped aside for a drag ${how}; once it has closed, ⌘Return sends once`, async ({
      page,
    }) => {
      await search(page, "heat");
      await startDrag(page, result(page, TASK));
      if (how === "taken by the composer") await dropOnComposer(page);
      else {
        await page.mouse.move(NOWHERE.x, NOWHERE.y, { steps: 6 });
        await page.mouse.up();
        await expect(palette(page)).not.toHaveAttribute("data-aside");
        await expect(field(page)).toBeFocused();
        await page.keyboard.press("Escape");
      }
      await expect(palette(page)).toHaveCount(0);
      await composer(page).fill("Which one is cheaper?");
      await page.getByTestId("transcript").focus();
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect.poll(() => sent(page, "sendMessage")).toHaveLength(1);
      await expect(composer(page)).toHaveValue("");
    });

  test("cancelled with Esc mid-drag, over the composer, nothing is added and Search is back as it was", async ({
    page,
  }) => {
    await search(page, "heat pum");
    const before = await shown(page);
    await startDrag(page, result(page, TASK));
    await overComposer(page);
    // Esc ends the browser's drag, as the system's does.
    await page.keyboard.press("Escape");
    await expect(palette(page)).not.toHaveAttribute("data-aside");
    await expect(box(page), "the composer's highlight ends with the drag").not.toHaveAttribute(
      "data-drop",
    );
    await expect(field(page)).toBeFocused();
    expect(await shown(page)).toEqual(before);
    await expect(chip(page)).toHaveCount(0);
    // The button let go afterwards drops nothing.
    await page.mouse.up();
    await expect(chip(page)).toHaveCount(0);
    await expect(palette(page)).toBeVisible();
    await typingGoesOn(page);
  });

  test("#7263: ⌘Return links the chosen chat and its foot says so, and over Settings opens it as Return does", async ({
    page,
  }) => {
    const foot = palette(page).locator(".s-foot");
    await openFixture(page, CHAT);
    await onEngine(page);
    await composer(page).click();
    await page.keyboard.press("ControlOrMeta+K");
    await page.keyboard.type("heat pum");
    await expect(result(page, TASK)).toHaveAttribute("aria-selected", "true");
    await expect(foot).toContainText("Link in this chat");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect(chip(page)).toHaveText(TASK);
    await expect(composer(page)).toBeFocused();
    await page.getByRole("button", { name: `Remove ${TASK}` }).click();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(page.locator(".settings-pane")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+K");
    await page.keyboard.type("heat pum");
    await expect(result(page, TASK)).toHaveAttribute("aria-selected", "true");
    await expect(foot).toHaveText("↑↓ Move · ↵ Open · Esc Close");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(palette(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: new RegExp(`${TASK}\\. Show details\\.`) }),
    ).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
  });

  test("a click on a task opens it and adds nothing, and only task rows can be dragged", async ({
    page,
  }) => {
    // "o" finds bots, tasks and messages, and more: only the tasks can be dragged.
    await search(page, "o");
    await expect(palette(page).getByTestId("search-group-messages")).toBeVisible();
    const rows = await results(page).evaluateAll((all) =>
      all.map((row) => [row.getAttribute("data-kind"), row.getAttribute("draggable")]),
    );
    const kinds = new Set(rows.map(([kind]) => kind));
    for (const kind of ["bot", "task", "message", "action"]) expect(kinds).toContain(kind);
    for (const [kind, can] of rows) expect(can, kind!).toBe(kind === "task" ? "true" : null);
    await field(page).fill("heat");
    await result(page, TASK).click();
    await expect(palette(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: new RegExp(`${TASK}\\. Show details\\.`) }),
    ).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
  });

  test("while Search fades out of the way and back only its opacity moves", async ({ page }) => {
    await search(page, "heat");
    await watchMotion(page);
    await startDrag(page, result(page, TASK));
    await expect(palette(page)).toHaveCSS("opacity", "0");
    expect(await motion(page)).toEqual(["opacity"]);
    await page.mouse.move(NOWHERE.x, NOWHERE.y, { steps: 2 });
    await page.mouse.up();
    await expect(palette(page)).toHaveCSS("opacity", "1");
    expect(await motion(page)).toEqual(["opacity", "opacity"]);
  });
});

for (const [name, query, reduced] of [
  ["the system's", CHAT, true],
  ["the app's own", `${CHAT}&motion=reduce`, false],
] as const) {
  test.describe(`with ${name} reduced motion`, () => {
    test.use({ ...contextFor(WIDE), ...(reduced ? { reducedMotion: "reduce" as const } : {}) });

    test("Search is out of the way at once and back at once, with nothing moving", async ({
      page,
    }) => {
      await search(page, "heat", query);
      await watchMotion(page);
      await startDrag(page, result(page, TASK));
      expect(await palette(page).evaluate((layer) => getComputedStyle(layer).opacity)).toBe("0");
      await page.mouse.move(NOWHERE.x, NOWHERE.y, { steps: 2 });
      await page.mouse.up();
      await expect(palette(page)).not.toHaveAttribute("data-aside");
      expect(await palette(page).evaluate((layer) => getComputedStyle(layer).opacity)).toBe("1");
      expect(await motion(page)).toEqual([]);
      await startDrag(page, result(page, TASK));
      await dropOnComposer(page);
      await expect(chip(page)).toHaveText(TASK);
    });
  });
}

test.describe("at phone width", () => {
  test.use(contextFor(PHONE));

  test("a task's row is not draggable, and a press opens it", async ({ page }) => {
    await openFixture(page, CHAT);
    await page.keyboard.press("ControlOrMeta+K");
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("heat");
    await expect(result(page, TASK)).toBeVisible();
    await expect(result(page, TASK)).not.toHaveAttribute("draggable");
    await result(page, TASK).click();
    await expect(palette(page)).toHaveCount(0);
    await expect(chip(page)).toHaveCount(0);
  });
});
