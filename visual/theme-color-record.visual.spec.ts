// The record of the app's stylesheets, read from the real CSSOM of the chat scene, names the theme
// color that paints the sidebar, your message and the task's faint context line (#3362). Nothing is
// drawn yet: the theme editor's Inspect will be built on this. As a check that the cascade was
// read right, each named color's value now is the color the browser computed for the part.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES, THEMES } from "./fixture.ts";

/** The table, the record, the resolver and its DOM adapter, as one script for the page. */
const SOURCE = ["paint-tokens.ts", "inspect/record.ts", "inspect/resolve.ts", "inspect/elements.ts"]
  .map((path) =>
    stripTypeScriptTypes(
      readFileSync(new URL(`../packages/ui/src/appearance/${path}`, import.meta.url), "utf8"),
    )
      .replaceAll(/^import\s[^;]*;$/gm, "")
      .replaceAll(/^export /gm, ""),
  )
  .join("\n");

/** What the page holds on `window.colorRecord` (resolve.ts). */
type ColorRecord = {
  record: unknown;
  elements: unknown;
  resolve: {
    paintOf(
      element: Element,
      property: string,
    ): { kind: "token"; token: string } | { kind: "fixed" | "none" };
  };
  usesOf(record: unknown, elements: unknown, token: string): { element: Element; box: Box }[];
};
type Box = { x: number; y: number; width: number; height: number };

/** Puts the record of the page now on `window.colorRecord`; evaluated, as the page's CSP allows. */
async function withRecord(page: Page) {
  await page.evaluate(`(() => {
    ${SOURCE}
    const record = readRecord(document);
    const elements = domElements(document);
    window.colorRecord = { record, elements, resolve: resolver(record, elements), usesOf };
  })()`);
}

/**
 * The theme color that paints `property` of the part (or "fixed" or "none"), the color the browser
 * computed for it, and that theme color's value now, computed the same way.
 */
const paintOf = (part: Locator, property: string) =>
  part.evaluate((element, property) => {
    const { resolve } = (window as unknown as { colorRecord: ColorRecord }).colorRecord;
    const paint = resolve.paintOf(element, property);
    const token = paint.kind === "token" ? paint.token : paint.kind;
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.setProperty(property, `var(${token})`);
    const value = getComputedStyle(probe).getPropertyValue(property);
    probe.remove();
    return { token, computed: getComputedStyle(element).getPropertyValue(property), value };
  }, property);

/** The shown uses of `token`: how many, whether each has a size, the part's own box and its block. */
const usesOf = (part: Locator, token: string) =>
  part.evaluate((element, token) => {
    const { record, elements, usesOf } = (window as unknown as { colorRecord: ColorRecord })
      .colorRecord;
    const uses = usesOf(record, elements, token);
    const { x, y, width, height } = element.getBoundingClientRect();
    return {
      count: uses.length,
      sized: uses.every(({ box }) => box.width >= 1 && box.height >= 1),
      box: uses.find((use) => use.element === element)?.box ?? null,
      block: { x, y, width, height },
    };
  }, token);

/** Whether the part is wholly inside the window. */
async function inView(page: Page, part: Locator) {
  const box = await part.boundingBox();
  const { height } = page.viewportSize()!;
  return box !== null && box.y >= 0 && box.y + box.height <= height;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    if (size.phone && theme === "light") continue;
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#3362: the record names the sidebar's, your message's and the context line's colors ${size.name} ${theme}`, async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`, theme);
        const mine = page.locator('.msg[data-role="user"] .bubble').first();
        const context = page.getByTestId("task-context");
        await expect(mine).toBeVisible();
        await expect(context).toHaveText(/^Context:/);
        await withRecord(page);

        if (!size.phone) {
          const rail = page.locator(".rail").first();
          await expect(rail).toBeVisible();
          const sidebar = await paintOf(rail, "background-color");
          expect(sidebar.token).toBe("--bg-rail");
          expect(sidebar.computed).toBe(sidebar.value);
        }

        const fill = await paintOf(mine, "background-color");
        expect(fill.token).toBe("--bubble-user");
        expect(fill.computed).toBe(fill.value);
        const words = await paintOf(mine, "color");
        expect(words.token).toBe("--bubble-user-text");
        expect(words.computed).toBe(words.value);

        // The context line is written in the faint text color, the quieter of the two.
        const faint = await paintOf(context, "color");
        expect(faint.token).toBe("--text-faint");
        expect(faint.computed).toBe(faint.value);

        // Its uses are shown parts with a size. The transcript opens at its end, so the context
        // line at its top is scrolled away and isn't one; scrolled into view, it is, with a ring
        // that hugs its words rather than spanning the column.
        const away = await usesOf(context, "--text-faint");
        expect(away.box).toBeNull();
        expect(away.sized).toBe(true);
        await context.scrollIntoViewIfNeeded();
        await expect.poll(async () => inView(page, context)).toBe(true);
        const line = await usesOf(context, "--text-faint");
        expect(line.count).toBeGreaterThan(away.count);
        expect(line.box).not.toBeNull();
        expect(line.box!.width).toBeLessThan(line.block.width);
        expect(line.box!.height).toBeGreaterThan(0);

        const last = page.locator('.msg[data-role="user"] .bubble').last();
        await last.scrollIntoViewIfNeeded();
        await expect.poll(async () => inView(page, last)).toBe(true);
        const bubbles = await usesOf(last, "--bubble-user");
        expect(bubbles.sized).toBe(true);
        expect(bubbles.box).toEqual({
          x: bubbles.block.x,
          y: bubbles.block.y,
          width: bubbles.block.width,
          height: bubbles.block.height,
        });
      });
    });
  }
}
