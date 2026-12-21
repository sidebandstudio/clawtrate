// Settings › Appearance: light, dark or the system's beside the title, the gallery of themes, and
// your messages. A theme repaints the whole window, and its colours are drawn before the
// app's bundle runs the next time. Pictures: Appearance in dark and light at both widths, and a
// chat under a dark theme and a light one.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  await expect(settings.getByRole("button", { name: "Attach image" })).toBeVisible();
  return settings;
}

const root = (page: Page) =>
  page.evaluate(() => ({
    palette: document.documentElement.dataset.palette,
    ground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
  }));

test.describe("sidebar pictures", () => {
  test.use(contextFor(WIDE, "light"));

  test("the chosen size survives a restart and leaves the folded rail alone", async ({ page }) => {
    await openFixture(page, SCENE, "light");
    const picture = page.getByTestId("bot").first().locator(".presence");
    await expect(picture).toHaveCSS("width", "32px");
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const folded = await picture.evaluate((node) => getComputedStyle(node).width);
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    for (const [name, width] of [
      ["Small", "28px"],
      ["Large", "40px"],
    ] as const) {
      const settings = await appearance(page);
      await settings
        .getByRole("radiogroup", { name: "Sidebar pictures" })
        .getByRole("radio", { name })
        .click();
      await page.keyboard.press("Escape");
      await expect(picture).toHaveCSS("width", width);
    }
    await page.reload();
    await expect(picture).toHaveCSS("width", "40px");
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(picture).toHaveCSS("width", folded);
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`appearance ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("Appearance: the mode beside the title, the themes, your messages", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        const modes = settings.getByRole("radiogroup", { name: "Appearance" });
        await expect(modes.getByRole("radio", { checked: true })).toHaveAccessibleName(
          theme === "dark" ? "Dark" : "Light",
        );
        const cards = settings.getByRole("list", { name: "Themes" }).getByRole("listitem");
        await expect(cards).toHaveCount(14);
        await expect(cards.nth(1)).toContainText("Sundown");
        await expect(cards.nth(5)).toContainText("Ember");
        await expect(cards.nth(6)).toContainText("Downtown");
        await expect(
          settings.getByRole("button", { name: "Use Clawtrate", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(
          settings
            .getByRole("radiogroup", { name: "Your messages" })
            .getByRole("radio", { checked: true }),
        ).toHaveAccessibleName("Accent");
        await picture(page, `appearance-${theme}-${size.name}.png`);
      });

      test("a theme repaints the chats at once", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        const name = theme === "dark" ? "Ocean" : "Solstice";
        const before = await root(page);
        await settings.getByRole("button", { name: `Use ${name}`, exact: true }).click();
        await expect(
          settings.getByRole("button", { name: `Use ${name}`, exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        const after = await root(page);
        expect(after.palette).toBe(name.toLowerCase());
        expect(after.ground).not.toBe(before.ground);
        // Escape goes back a level at a time: on a phone the section's list comes first.
        await page.keyboard.press("Escape");
        if (size.phone) await page.keyboard.press("Escape");
        await expect(settings).toHaveCount(0);
        await expect(page.getByTestId("transcript")).toBeVisible();
        await picture(page, `appearance-chat-${name.toLowerCase()}-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("appearance before the app draws", () => {
  test.use(contextFor(WIDE, "dark"));

  test("draws a chosen theme's colours before the bundle runs, and the card menu switches appearance", async ({
    page,
  }) => {
    await openFixture(page, SCENE, "dark");
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Options for Lagoon" }).click();
    await page.getByRole("menuitem", { name: "Use in light mode" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(settings.getByRole("button", { name: "Use Lagoon", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const chosen = await root(page);
    expect(chosen.palette).toBe("lagoon");

    // Hold the app's bundle: until it runs, only the page's head and stylesheet draw.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/assets\/index-[^/]*\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/?${SCENE}`, { waitUntil: "commit" });
    const early = () =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        ground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
        rendered: (document.getElementById("root")?.childElementCount ?? 0) > 0,
      }));
    await expect.poll(async () => (await early()).ground, { timeout: 5_000 }).toBe(chosen.ground);
    expect(await early()).toEqual({ theme: "light", ground: chosen.ground, rendered: false });
    release();
    await page.locator(".app").waitFor();
    expect(await root(page)).toEqual(chosen);
  });
});

for (const size of SIZES) {
  test.describe(`Themes toolbar at ${size.width}`, () => {
    test.use(contextFor(size));
    test("#3384: the heading, saved count and full button labels fit with zero, one and several saved themes", async ({
      page,
    }) => {
      await openFixture(page, SCENE);
      const settings = await appearance(page);
      const toolbar = settings.locator(".ap-heading");
      for (const [count, name] of ["", "Ocean", "Iris"].entries()) {
        if (name) {
          await settings.getByRole("button", { name: "Options for " + name, exact: true }).click();
          await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
        }
        await expect(toolbar.locator(":scope > *")).toHaveText([
          "Themes",
          ...(count ? [count + " saved"] : []),
          "Import theme",
          "Add theme",
        ]);
        await toolbar.scrollIntoViewIfNeeded();
        const layout = await toolbar.evaluate((bar) => {
          const inside = (box: DOMRect, bounds: DOMRect) =>
            box.left >= bounds.left &&
            box.right <= bounds.right &&
            box.top >= bounds.top &&
            box.bottom <= bounds.bottom;
          const overlaps = (a: DOMRect, b: DOMRect) =>
            a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
          const toolbar = bar.getBoundingClientRect();
          const viewport = new DOMRect(0, 0, innerWidth, innerHeight);
          const items = Array.from(bar.children);
          const boxes = items.map((item) => item.getBoundingClientRect());
          const issues: string[] = [];
          for (const [index, item] of items.entries()) {
            const box = boxes[index]!;
            const label = item.textContent;
            if (!inside(box, toolbar) || !inside(box, viewport))
              issues.push(label + " outside the toolbar or window");
            if (boxes.slice(0, index).some((other) => overlaps(box, other)))
              issues.push(label + " overlaps another item");
            // The count and “saved” can be separate text nodes. Measure both, excluding the icon.
            const range = document.createRange();
            range.selectNodeContents(item);
            if (item.firstElementChild) range.setStartAfter(item.firstElementChild);
            const text = range.getBoundingClientRect();
            if (!text.width || !inside(text, box)) issues.push(label + " is clipped");
            if (Array.from(range.getClientRects()).some((rect) => rect.top !== text.top))
              issues.push(label + " wraps");
          }
          const rows = boxes.map((box) => Math.round(box.y + box.height / 2));
          return { issues, rows };
        });
        expect.soft(layout.issues, `${count} saved`).toEqual([]);
        const title = layout.rows[0]!;
        const actions = layout.rows.at(-1)!;
        expect.soft(layout.rows).toEqual([title, ...(count ? [title] : []), actions, actions]);
        if (size.phone) expect.soft(actions).toBeGreaterThan(title);
        else expect.soft(actions).toBe(title);
      }
    });
  });
}
