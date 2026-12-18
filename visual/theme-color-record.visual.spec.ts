// The record of the app's stylesheets, read from the real CSSOM of the chat scene, names the theme
// color that paints the sidebar, your message and the task's faint context line (#3362). Nothing is
// drawn yet: the theme editor's Inspect will be built on this. As a check that the cascade was
// read right, each named color's value now is the color the browser computed for the part.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES, THEMES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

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

/** For each of the parts, its ring box if it is a use of `token`, else null. */
const usesAmong = (parts: Locator, token: string) =>
  parts.evaluateAll((all, token) => {
    const { record, elements, usesOf } = (window as unknown as { colorRecord: ColorRecord })
      .colorRecord;
    const uses = usesOf(record, elements, token);
    return all.map((element) => uses.find((use) => use.element === element)?.box ?? null);
  }, token);

/** The part's box as the page lays it out. */
const boxOf = (part: Locator) =>
  part.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });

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

// The DOM adapter on a page of its own: what a pseudo-element and a field draw, state by state.
test.describe("the color record's reading of the page", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("#3362: counts a tab's underline only while it is painted: not at no opacity, nor hidden", async ({
    page,
  }) => {
    await page.setContent(`<style>
      :root { --text: #f4f4f5; --text-faint: #8a8a90; }
      button { position: relative; height: 40px; border: 0; background: none; color: var(--text-faint); }
      button::after {
        content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 2px;
        background: var(--text); opacity: 0;
      }
      button[aria-pressed="true"]::after { opacity: 1; }
      button.hidden::after { opacity: 1; visibility: hidden; }
    </style>
    <button aria-pressed="true">Schedule</button><button aria-pressed="false">History</button>
    <button aria-pressed="false" class="hidden">Calendar</button>`);
    await withRecord(page);
    const tabs = page.locator("button");
    const pressed = async () => (await usesAmong(tabs, "--text")).map((box) => box !== null);
    expect(await pressed()).toEqual([true, false, false]);
    await tabs.evaluateAll(([first, second]) => {
      first!.setAttribute("aria-pressed", "false");
      second!.setAttribute("aria-pressed", "true");
    });
    expect(await pressed()).toEqual([false, true, false]);
    // Their words are the faint text color in every state.
    expect((await usesAmong(tabs, "--text-faint")).map((box) => box !== null)).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("#3362: counts a filled field's value in the field's box, and its placeholder while empty", async ({
    page,
  }) => {
    await page.setContent(`<style>
      :root { --text: #f4f4f5; --text-faint: #8a8a90; }
      .input { display: block; width: 300px; height: 40px; color: var(--text); }
      .input::placeholder { color: var(--text-faint); }
    </style>
    <input class="input" placeholder="Address"><textarea class="input" placeholder="Note"></textarea>
    <input class="input" type="checkbox" checked>`);
    await withRecord(page);
    const fields = page.locator(".input");
    const [address, note] = [fields.nth(0), fields.nth(1)];
    const state = async () => ({
      text: await usesAmong(fields, "--text"),
      faint: (await usesAmong(fields, "--text-faint")).map((box) => box !== null),
    });
    const empty = { text: [null, null, null], faint: [true, true, false] };
    expect(await state()).toEqual(empty);
    await address.fill("x");
    expect(await state()).toEqual({
      text: [await boxOf(address), null, null],
      faint: [false, true, false],
    });
    await note.fill("y");
    expect(await state()).toEqual({
      text: [await boxOf(address), await boxOf(note), null],
      faint: [false, false, false],
    });
    await address.fill("");
    await note.fill("");
    expect(await state()).toEqual(empty);
  });
});

// The same, on the app's own screens.
test.describe("the color record on the app's tabs and fields", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("#3362: counts only the pressed routines tab toward the text color", async ({ page }) => {
    await openFixture(page, "scene=main&routines=on&others=show", "dark");
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const tabs = page.getByRole("group", { name: "Routine views" }).getByRole("button");
    await expect(tabs).toHaveCount(3);
    await expect(tabs.and(page.locator('[aria-pressed="true"]'))).toHaveCount(1);
    await withRecord(page);
    const pressed = await tabs.evaluateAll((all) =>
      all.map((each) => each.getAttribute("aria-pressed") === "true"),
    );
    expect((await usesAmong(tabs, "--text")).map((box) => box !== null)).toEqual(pressed);
  });

  test("#3362: counts the gateway address in the text color once it is filled, and its placeholder while empty", async ({
    page,
  }) => {
    await openFixture(page, "scene=connect", "dark");
    const address = page.getByRole("textbox", { name: "Gateway address" });
    await expect(address).toBeVisible();
    await address.fill("");
    await withRecord(page);
    const empty = async () => ({
      text: (await usesAmong(address, "--text"))[0],
      faint: (await usesAmong(address, "--text-faint"))[0] !== null,
    });
    expect(await empty()).toEqual({ text: null, faint: true });
    await address.fill("gateway.example");
    expect(await empty()).toEqual({ text: await boxOf(address), faint: false });
    await address.fill("");
    expect(await empty()).toEqual({ text: null, faint: true });
  });
});
