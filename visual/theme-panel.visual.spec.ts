// The theme panel (#3384): Add theme, Edit theme and Customize a copy in a panel over the app,
// opened from Appearance and from ⇧⌘E. It repaints the app as a color changes, is dragged by its
// header, resized from its corner and minimized to a pill; at phone width it is a sheet. Escape in
// it does nothing; Cancel and × put the saved theme back and say so in the rail with Undo, which
// brings the edit back. While an edit is open, Studio waits to send, and a changed edit blocks
// picking another theme. Pictures: dark and light at 1440, dark at phone width, each taken with the
// panel's motion run to its end. Every behaviour check waits on a settled state, never on a time.
import { contrastOf, mix, rgbOf } from "../packages/ui/src/appearance/colour.ts";
import { savedRecord, themeFileText } from "../packages/ui/src/appearance/theme-file.ts";
import { THEMES } from "../packages/ui/src/appearance/themes.ts";
import { MIDNIGHT } from "./theme-helpers.ts";
import { interfaceDesign } from "../packages/ui/test/studio-design.ts";
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  escapeSettings,
  expect,
  keysIn,
  openFixture,
  OTTO_DISK,
  NOW,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;

const panel = (page: Page) => page.getByTestId("theme-panel");
const pill = (page: Page) => page.getByTestId("theme-panel-pill");
const palette = (page: Page) => page.evaluate(() => document.documentElement.dataset.palette);
const notice = (page: Page) =>
  page.getByTestId("rail-notice").filter({ hasText: /^Discarded your changes/ });

/** Every animation and transition on `target` and below run to its end: the state it settles in. */
const still = (target: Locator) =>
  target.evaluate((element) => {
    for (const animation of element.getAnimations({ subtree: true })) animation.finish();
  });

/** The panel's motion run to its end, and the page drawn. */
async function settled(page: Page) {
  for (const each of [panel(page), pill(page)]) if ((await each.count()) > 0) await still(each);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

async function minimize(page: Page) {
  await panel(page).getByRole("button", { name: "Minimize" }).click();
  await expect(pill(page)).toBeVisible();
  await settled(page);
  await expect(panel(page)).toBeHidden();
}

async function clearOfControls(page: Page, root: Locator) {
  const box = (await pill(page).boundingBox())!;
  const overlaps = await root
    .locator("button, input, textarea, a[href], [role=button]")
    .evaluateAll(
      (controls, pill) =>
        controls
          .filter((control) => {
            if (control.closest("[inert], .tp-pill")) return false;
            const rect = control.getBoundingClientRect();
            // Scrolled-out rows keep their boxes, but only the part inside the pane is shown.
            const clip = control.closest(".b-section-body")?.getBoundingClientRect();
            return (
              rect.width &&
              rect.height &&
              Math.max(rect.top, clip?.top ?? 0) < pill.y + pill.height &&
              Math.min(rect.bottom, clip?.bottom ?? innerHeight) > pill.y &&
              rect.left < pill.x + pill.width &&
              rect.right > pill.x
            );
          })
          .map((control) => control.getAttribute("aria-label") || control.textContent),
      box,
    );
  expect(overlaps).toEqual([]);
}

async function checkPill(page: Page, control: Locator, phone: boolean) {
  await expect(control).toBeVisible();
  const viewport = page.viewportSize()!;
  if (phone) {
    await expect
      .poll(async () => {
        const composer = (await page.locator(".conversation .composer").boundingBox())!;
        const box = (await pill(page).boundingBox())!;
        return Math.round(composer.y - box.y - box.height);
      })
      .toBe(8);
    const box = (await pill(page).boundingBox())!;
    expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2);
  } else {
    const box = (await pill(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(48);
    expect(box.x + box.width).toBe(viewport.width - 16);
  }
  await clearOfControls(page, page.locator("body"));
}

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Add theme" })).toBeVisible();
  return settings;
}

/** ⇧⌘E: the panel on the theme in use, which is a gallery theme here, so a copy of it. */
async function shortcut(page: Page) {
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(panel(page)).toBeVisible();
  await settled(page);
}

/** The pointer away, the panel settled: a picture of exactly what it shows. */
async function picture(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await settled(page);
  await expect(page).toHaveScreenshot(name);
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`theme panel ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test(`#3384: the unfocused Simple fields have edges and the footer follows the last row in ${theme}`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByRole("button", { name: "Minimize" }).focus();
      const fields = panel(page).locator(".ap-name input, .ap-fields label > span");
      await expect(fields).toHaveCount(3);
      const edges = await fields.evaluateAll((items) => {
        const sample = document.createElement("span");
        sample.style.cssText = "color:var(--border-strong);background:var(--bg-inset)";
        document.body.append(sample);
        const { color, backgroundColor } = getComputedStyle(sample);
        sample.remove();
        return items.map((item) => {
          const style = getComputedStyle(item);
          return (
            style.backgroundColor === backgroundColor &&
            style.boxShadow.includes(color) &&
            style.boxShadow.includes("1px inset") &&
            color !== backgroundColor
          );
        });
      });
      expect(edges).toEqual(Array(3).fill(true));
      const layout = await panel(page)
        .locator(".tp-body")
        .evaluate((body) => ({
          gap:
            body.getBoundingClientRect().bottom -
            body.lastElementChild!.getBoundingClientRect().bottom,
          padding: parseFloat(getComputedStyle(body).paddingBottom),
          overflow: body.scrollHeight - body.clientHeight,
        }));
      expect(layout.overflow).toBe(0);
      expect(Math.abs(layout.gap - layout.padding)).toBeLessThan(1);
    });

    test(`#3384: the pill leaves Send and the transcript clear in ${theme}`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      const transcript = page.locator(".transcript-inner");
      const height = () => transcript.evaluate((el) => el.scrollHeight);
      const before = await height();
      await minimize(page);
      await checkPill(page, page.getByTestId("send"), !!size.phone);
      if (size.phone) {
        const box = (await pill(page).boundingBox())!;
        expect((await height()) - before).toBeGreaterThanOrEqual(box.height);
        const field = page.getByTestId("composer-input");
        await field.fill("One\nTwo\nThree");
        await checkPill(page, page.getByTestId("send"), true);
        await field.fill("");
        await pill(page).click();
        await expect.poll(height).toBe(before);
      }
    });

    test(`#3384: the pill stays clear of the Appearance controls in ${theme}`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await minimize(page);
      const at = await pill(page).boundingBox();
      const settings = await appearance(page);
      const gallery = settings.getByRole("list", { name: "Themes" });
      await gallery.scrollIntoViewIfNeeded();
      await settled(page);
      if (!size.phone) expect(await pill(page).boundingBox()).toEqual(at);
      const pane = (await settings.locator(".b-section-body").boundingBox())!;
      const box = (await pill(page).boundingBox())!;
      if (size.phone) expect(pane.y + pane.height).toBeLessThanOrEqual(box.y);
      else expect(box.y + box.height).toBeLessThanOrEqual(pane.y);
      await clearOfControls(page, settings);
    });

    test(`#3384: the panel over the chat, in ${theme}, matches its baseline`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await expect(panel(page).getByRole("heading", { name: "Customize a copy" })).toBeVisible();
      if (size.phone) await expect(panel(page)).toHaveAttribute("data-sheet", "");
      else await expect(panel(page)).not.toHaveAttribute("data-sheet");
      await picture(page, `theme-panel-chat-${theme}-${size.name}.png`);
    });

    test(`#3438: Advanced shows every color and its source in ${theme}`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      const editor = panel(page);
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await expect(editor.getByRole("searchbox", { name: "Filter colors" })).toBeVisible();
      await expect(editor.locator("[data-color]")).toHaveCount(51);
      await expect(editor.locator('[data-color="--text-muted"] p').first()).toHaveText(
        "From Background + Accent",
      );
      await picture(page, `theme-panel-advanced-${theme}-${size.name}.png`);
    });

    test(`#3384: the panel over Settings, in ${theme}, matches its baseline`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      const settings = await appearance(page);
      await settings.getByRole("button", { name: "Add theme" }).click();
      await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toBeFocused();
      await picture(page, `theme-panel-settings-${theme}-${size.name}.png`);
    });

    test(`#3384: the panel minimized to its pill, in ${theme}, matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(pill(page)).toBeVisible();
      await settled(page);
      await expect(panel(page)).toBeHidden();
      await expect(pill(page)).toBeFocused();
      await picture(page, `theme-panel-pill-${theme}-${size.name}.png`);
    });

    test(`#3384: a color repaints the app as it changes, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByLabel("Accent color").fill("#e0b040");
      await expect.poll(() => palette(page)).toBe("preview");
      await expect
        .poll(() =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
          ),
        )
        .not.toBe("");
      await picture(page, `theme-panel-live-${theme}-${size.name}.png`);
    });

    test(`#3384: a discarded edit says so in the rail with Undo, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByLabel("Background color").fill("#203040");
      await expect.poll(() => palette(page)).toBe("preview");
      await panel(page).getByRole("button", { name: "Close" }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect.poll(() => palette(page)).toBe("clawtrate");
      await expect(notice(page)).toHaveText(/^Discarded your changes to Clawtrate copy\./);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
      // Held under the pointer, the notice stays while it is pictured, whatever the pace.
      await notice(page).locator("span").first().hover();
      await expect(page).toHaveScreenshot(`theme-panel-discarded-${theme}-${size.name}.png`);
    });

    test(`#3384: Studio waits to send while an edit is open, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      // Minimized, the edit is still open: Studio still waits for it.
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(pill(page)).toBeVisible();
      await appearance(page);
      await expect(page.getByText("Finish editing Clawtrate copy first.")).toBeVisible();
      await page.getByRole("textbox", { name: /theme/i }).first().fill("A calm sea at dusk");
      await expect(page.getByRole("button", { name: /Apply and save theme/ })).toBeDisabled();
      await picture(page, `theme-panel-studio-${theme}-${size.name}.png`);
    });
  });
}

test.describe("theme panel behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3384: an unnamed edit comes forward from the chooser and Cmd/Ctrl+Z restores the discarded draft", async ({
    page,
  }) => {
    await openFixture(page, SCENE + "&search=on");
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Use Iris", exact: true }).click();
    const earlier = settings.getByRole("button", { name: "Undo theme switch", exact: true });
    await expect(earlier).toBeVisible();
    await settings.getByRole("button", { name: "Add theme" }).click();
    const field = panel(page).getByLabel("Accent color");
    await field.fill("#fea711");
    await minimize(page);
    await expect(pill(page)).toHaveText("Add theme");
    await expect(settings.getByText("Finish editing your new theme first.")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+y");
    await page.getByRole("option", { name: "Ocean", exact: true }).click();
    await expect(panel(page).getByRole("status")).toHaveText(
      "Finish editing your new theme first.",
    );
    await expect(panel(page).getByLabel("Theme name")).toBeFocused();
    await expect(field).toHaveValue("#fea711");
    await panel(page).getByRole("button", { name: "Close" }).click();
    const discarded = page
      .getByTestId("rail-notice")
      .filter({ hasText: "Discarded your new theme." });
    await expect(discarded.getByRole("button", { name: "Undo" })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(discarded).toHaveCount(0);
    await expect(earlier).toBeVisible();
    await expect(field).toHaveValue("#fea711");
    await expect(panel(page).getByLabel("Theme name")).toHaveValue("");
  });

  test("#3384: Surprise me and send wait together until a clean edit closes without a notice", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    const surprise = settings.getByRole("button", { name: "Surprise me" });
    const send = settings.getByRole("button", { name: /Apply and save theme/ });
    const prompt = settings.getByRole("textbox", { name: "Describe a theme" });
    await expect(surprise).toBeEnabled();
    await shortcut(page);
    await minimize(page);
    await expect(surprise).toBeDisabled();
    await prompt.fill("A calm sea at dusk");
    await expect(send).toBeDisabled();
    await expect(settings.getByText("Finish editing Clawtrate copy first.")).toBeVisible();
    await pill(page).click();
    await panel(page).getByRole("button", { name: "Close" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId("rail-notice")).toHaveCount(0);
    await expect(send).toBeEnabled();
    await prompt.clear();
    await expect(surprise).toBeEnabled();
  });

  // CSS pixels after zooming a short window, on each side of the sheet breakpoint.
  for (const viewport of [
    { width: 180, height: 112 },
    { width: 300, height: 187 },
    { width: 720, height: 224 },
  ]) {
    test(`#7233: the theme name, colors and Save stay in reach at ${viewport.width} × ${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openFixture(page, SCENE);
      await shortcut(page);
      const editor = panel(page);
      const reach = async (control: Locator) => {
        await control.scrollIntoViewIfNeeded();
        await expect(control).toBeInViewport({ ratio: 1 });
      };
      const name = editor.getByRole("textbox", { name: "Theme name" });
      await reach(name);
      await name.fill("Harbour");
      const accent = editor.getByLabel("Accent color", { exact: true });
      await reach(accent);
      await accent.fill("#e0b040");
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await reach(editor.getByRole("searchbox", { name: "Filter colors" }));
      const save = editor.getByRole("button", { name: "Save theme" });
      await reach(save);
      await save.click();
      await expect(editor).toHaveCount(0);
      await expect.poll(() => palette(page)).toMatch(/^custom-/);
    });
  }

  test("#3384: opens from Add theme, Edit theme, Customize a copy and ⇧⌘E", async ({ page }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await expect(panel(page).getByRole("heading", { name: "Add theme" })).toBeVisible();
    await panel(page).getByRole("textbox", { name: "Theme name" }).fill("Harbour");
    await panel(page).getByRole("button", { name: "Save theme" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(settings.getByRole("status").filter({ hasText: "Saved Harbour" })).toBeVisible();
    // A saved theme is edited in place; a gallery theme as a copy.
    const card = settings.getByRole("listitem").filter({ hasText: "Harbour" });
    await card.getByRole("button", { name: "Options for Harbour" }).click();
    await page.getByRole("menuitem", { name: "Edit theme" }).click();
    await expect(panel(page).getByRole("heading", { name: "Edit theme" })).toBeVisible();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue("Harbour");
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(panel(page)).toHaveCount(0);
    const ocean = settings.getByRole("listitem").filter({ hasText: /^Ocean$/ });
    await ocean.getByRole("button", { name: "Options for Ocean" }).click();
    await page.getByRole("menuitem", { name: "Customize a copy" }).click();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue(
      "Ocean copy",
    );
    await panel(page).getByRole("button", { name: "Close" }).click();
    await escapeSettings(page);
    // The shortcut, on the theme in use: Harbour, saved, so in place.
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await expect(panel(page).getByRole("heading", { name: "Edit theme" })).toBeVisible();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue("Harbour");
  });

  test("#3568: Customize a copy of Ocean with a new accent keeps its picture: the chat snows in dark over the copy's colors and is still in light", async ({
    page,
  }) => {
    await enableExtended(page);
    // Ocean in use on the first load only; the copy stays in use after a reload.
    await page.addInitScript(() => {
      if (localStorage.getItem("clawtrate.themes") === null)
        localStorage.setItem("clawtrate.themes", JSON.stringify({ dark: "ocean", light: "ocean" }));
    });
    // The clock paused before the page loads, and stepped a frame at a time to draw.
    await page.clock.install({ time: NOW });
    await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
    const canvas = page.locator(".conversation .chat-landscape > canvas");
    const drawn = async () => {
      for (let step = 0; step < 60 && (await canvas.count()) === 0; step++)
        await page.clock.runFor(16);
      await expect(canvas).toBeAttached();
    };
    /** The chat's picture, as a digest of every pixel. */
    const picture = () =>
      canvas.evaluate(async (element: HTMLCanvasElement) => {
        const context = element.getContext("2d")!;
        const { data } = context.getImageData(0, 0, element.width, element.height);
        const digest = await crypto.subtle.digest("SHA-256", data);
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      });
    const html = page.locator("html");
    const visit = async (theme: "dark" | "light") => {
      // The page's clock: set above.
      await page.goto(`/?${SCENE}&theme=${theme}`);
      await page.locator(".app").waitFor();
      await drawn();
    };
    await visit("dark");
    await expect(html).toHaveAttribute("data-scene-effect", "snow");
    const original = await picture();
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Options for Ocean", exact: true }).click();
    await page.getByRole("menuitem", { name: "Customize a copy" }).click();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue(
      "Ocean copy",
    );
    await panel(page).getByLabel("Accent color").fill("#d94f8a");
    // Editing, as before: the new colors over Ocean's own picture, its snow stopped.
    await settings.locator("#b-section-title").click();
    await escapeSettings(page);
    await expect(panel(page)).toBeVisible();
    await expect(html).toHaveAttribute("data-palette", "preview");
    await drawn();
    expect(await picture()).toBe(original);
    await expect(html).not.toHaveAttribute("data-scene-alive", /.*/);
    await panel(page).getByRole("button", { name: "Save theme" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(
      page.getByTestId("rail-notice").filter({ hasText: "Saved Ocean copy" }),
    ).toBeVisible();
    const [record] = JSON.parse(
      (await page.evaluate(() => localStorage.getItem("clawtrate.saved-themes")))!,
    ) as Record<string, unknown>[];
    expect(record).toMatchObject({
      name: "Ocean copy",
      scene: "alpine",
      look: { font: "rounded" },
      alive: { dark: { effect: "snow", aura: "none" } },
      dark: { accent: "#d94f8a" },
    });
    await expect(html).toHaveAttribute("data-palette", record!.id as string);
    await drawn();
    // The same subject in the copy's own colors, snowing.
    const copied = await picture();
    expect(copied).not.toBe(original);
    await expect(html).toHaveAttribute("data-scene-alive", "");
    await expect(html).toHaveAttribute("data-scene-effect", "snow");
    await expect(html).toHaveAttribute("data-look-font", "rounded");
    await visit("light");
    await expect(html).toHaveAttribute("data-palette", record!.id as string);
    await expect(canvas).toBeVisible();
    await expect(html).not.toHaveAttribute("data-scene-alive", /.*/);
    await expect(html).toHaveAttribute("data-look-font", "rounded");
  });

  test("#3384: the editor shortcut leaves an import alone and a theme pick preserves its JSON", async ({
    page,
  }) => {
    await openFixture(page, SCENE + "&search=on");
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Import theme" }).click();
    const dialog = page.getByRole("dialog", { name: "Import theme" });
    const field = dialog.getByRole("textbox", { name: "Theme JSON" });
    await field.fill('{"name":"Sea"}');
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await expect(panel(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+y");
    await page.getByRole("option", { name: "Ocean", exact: true }).click();
    await expect(dialog.getByRole("status")).toHaveText("Finish editing your new theme first.");
    await expect(field).toHaveValue('{"name":"Sea"}');
    expect(await palette(page)).toBe("clawtrate");
  });

  test("#3384: looking at the other side repaints a new theme without changing its fields", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByRole("button", { name: "Light", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByTestId("rail-notice")).toHaveCount(0);
  });

  test("#3384: Escape in the panel does nothing: the edit, the panel and Settings all stay", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByLabel("Background color").fill("#203040");
    const info = panel(page).getByRole("button", { name: "About Text stays readable" });
    await info.focus();
    await expect(panel(page).getByRole("note")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page).getByRole("note")).toBeHidden();
    await panel(page).getByLabel("Background color").focus();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeVisible();
    await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
    expect(await palette(page)).toBe("preview");
  });

  test("#3384: Undo brings a discarded edit back as it was, and Cancel with no change says nothing", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    await shortcut(page);
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);

    await shortcut(page);
    await panel(page).getByRole("textbox", { name: "Theme name" }).fill("Tide");
    await panel(page).getByLabel("Accent color").fill("#e0b040");
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => palette(page)).toBe("clawtrate");
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue("Tide");
    await expect(panel(page).getByLabel("Accent color")).toHaveValue("#e0b040");
    await expect.poll(() => palette(page)).toBe("preview");
  });

  test("#3384: the edit survives moving between screens and painting stays while minimized", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByLabel("Background color").fill("#203040");
    // Escape in the panel is the panel's: Settings is left from outside it.
    await settings.locator("#b-section-title").click();
    await escapeSettings(page);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByLabel("Background color")).toHaveValue("#203040");
    await panel(page).getByRole("button", { name: "Minimize" }).click();
    await expect(pill(page)).toBeVisible();
    expect(await palette(page)).toBe("preview");
    await pill(page).click();
    await expect(pill(page)).toBeHidden();
    await expect(panel(page)).toBeVisible();
    // Back from its pill, an Add theme panel gives the keyboard to its name.
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toBeFocused();
  });

  test("#3384: a changed edit blocks picking another theme; a clean one gives way", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByRole("textbox", { name: "Theme name" }).fill("Tide");
    const ocean = settings.getByRole("listitem").filter({ hasText: /^Ocean$/ });
    await ocean.getByRole("button", { name: "Use Ocean", exact: true }).click();
    await expect(panel(page).getByRole("status")).toHaveText("Finish editing Tide first.");
    await expect(ocean.getByRole("button", { name: "Use Ocean", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await shortcut(page);
    await ocean.getByRole("button", { name: "Use Ocean", exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(ocean.getByRole("button", { name: "Use Ocean", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  for (const rate of [6, 30])
    test(`#3384: dragged by its header, resized from its corner within its bounds, and kept, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await openFixture(page, SCENE);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await shortcut(page);
      const box = async () => (await panel(page).boundingBox())!;
      const from = await box();
      expect(from.x + from.width).toBe(WIDE.width - 16);
      expect(from.y).toBe(48);
      // Dragged by its title: it follows the pointer exactly.
      const title = panel(page).getByRole("heading", { name: "Customize a copy" });
      const grabAt = (await title.boundingBox())!;
      await page.mouse.move(grabAt.x + 10, grabAt.y + 5);
      await page.mouse.down();
      await page.mouse.move(grabAt.x - 390, grabAt.y + 105, { steps: 6 });
      await expect(panel(page)).toHaveAttribute("data-moving", "move");
      await page.mouse.up();
      await expect(panel(page)).not.toHaveAttribute("data-moving");
      const moved = await box();
      expect([moved.x - from.x, moved.y - from.y]).toEqual([-400, 100]);
      await minimize(page);
      await pill(page).click();
      await settled(page);
      expect(await box()).toEqual(moved);
      // Never past the window's edge, nor under the title band.
      await page.mouse.move(grabAt.x - 390, grabAt.y + 105);
      await page.mouse.down();
      await page.mouse.move(-500, -500, { steps: 4 });
      await page.mouse.up();
      const clamped = await box();
      expect([clamped.x, clamped.y]).toEqual([16, 48]);
      // Resized from its corner, never below its least size.
      const grip = (await panel(page).locator(".tp-grip").boundingBox())!;
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(clamped.x + 100, clamped.y + 100, { steps: 4 });
      await expect(panel(page)).toHaveAttribute("data-moving", "size");
      await page.mouse.up();
      const least = await box();
      expect([least.width, least.height]).toEqual([320, 260]);
      const body = panel(page).locator(".tp-body");
      await expect(body).toHaveCSS("overflow-y", "auto");
      expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      // Kept for this window: reopened after a reload, where it was left.
      await openFixture(page, SCENE);
      await shortcut(page);
      expect(await box()).toEqual(least);
      const corner = (await panel(page).locator(".tp-grip").boundingBox())!;
      await page.mouse.move(corner.x + 9, corner.y + 9);
      await page.mouse.down();
      await page.mouse.move(WIDE.width + 50, WIDE.height + 50, { steps: 4 });
      await page.mouse.up();
      expect(await box()).toEqual({
        x: 16,
        y: 48,
        width: WIDE.width - 32,
        height: WIDE.height - 64,
      });
    });

  for (const rate of [6, 30])
    test(`#3384: minimize and restore, at ${rate}x`, async ({ page }) => {
      if (rate === 30) test.slow();
      await openFixture(page, SCENE);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await shortcut(page);
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(panel(page)).toHaveAttribute("data-minimized", "");
      await expect(pill(page)).toBeVisible();
      await expect(pill(page)).toHaveText("Customize a copy · Clawtrate copy");
      // Minimized, nothing of it takes a press or the keyboard.
      await expect(panel(page)).toHaveAttribute("inert");
      await settled(page);
      const motion = await panel(page).evaluate((el) => {
        const style = getComputedStyle(el);
        return {
          scale: new DOMMatrix(style.transform).a,
          origin: style.transformOrigin,
          width: parseFloat(style.width),
          properties: style.transitionProperty,
          opacity: style.opacity,
        };
      });
      expect(motion.scale).toBeCloseTo(0.96);
      expect(motion.origin).toBe(`${motion.width}px 0px`);
      expect(motion.properties).toBe("opacity, visibility, transform");
      expect(motion.opacity).toBe("0");
      await page.keyboard.press("ControlOrMeta+Shift+E");
      await expect(pill(page)).toBeHidden();
      await expect(panel(page)).not.toHaveAttribute("data-minimized");
      // Motion is transform and opacity only.
      const moved = await panel(page).evaluate(() => {
        const sheet = [...document.styleSheets].flatMap((each) => {
          try {
            return [...each.cssRules];
          } catch {
            return [];
          }
        });
        return sheet
          .filter(
            (rule): rule is CSSKeyframesRule =>
              rule instanceof CSSKeyframesRule && rule.name.startsWith("tp-"),
          )
          .flatMap((rule) =>
            [...rule.cssRules].flatMap((frame) =>
              [...(frame as CSSKeyframeRule).style].filter((name) => name !== "visibility"),
            ),
          );
      });
      expect([...new Set(moved)].sort()).toEqual(["opacity", "transform"]);
    });

  test("#3384: under reduced motion it opens and minimizes with nothing moving", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, SCENE);
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await expect(panel(page)).toBeVisible();
    await settled(page);
    const fade = () =>
      page.locator(".theme-panel, .tp-pill").evaluateAll((elements) =>
        elements.map((el) => {
          const style = getComputedStyle(el);
          return {
            transition: style.transitionProperty,
            transform: style.transform,
            animation: style.animationName,
          };
        }),
      );
    const onlyFade = { transition: "opacity, visibility", transform: "none", animation: "none" };
    expect(await fade()).toEqual([onlyFade, onlyFade]);
    await minimize(page);
    expect(await fade()).toEqual([onlyFade, onlyFade]);
    await pill(page).click();
    await settled(page);
    expect(await fade()).toEqual([onlyFade, onlyFade]);
  });

  test("#3384: ⇧⌘E is in the shortcuts list", async ({ page }) => {
    await openFixture(page, SCENE);
    await page.keyboard.press("ControlOrMeta+/");
    const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(list.getByText("Edit the theme in use")).toBeVisible();
    // Exact: named, these keys are also the start of Ctrl+Shift+Enter.
    await expect(list.getByText((await keysIn(page))("⇧⌘E"), { exact: true })).toBeVisible();
  });
});

const paintedChoice = (page: Page) =>
  page.evaluate(() => ({
    palette: document.documentElement.dataset.palette,
    background: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
    selection: localStorage.getItem("clawtrate.themes"),
    saved: localStorage.getItem("clawtrate.saved-themes"),
  }));

async function minimizedDraft(page: Page, background: string) {
  await openFixture(page, SCENE);
  const settings = await appearance(page);
  await settings.getByRole("button", { name: "Add theme" }).click();
  await panel(page).getByLabel("Theme name").fill("Tide");
  await panel(page).getByLabel("Background color").fill(background);
  await minimize(page);
  const draft = { palette: "preview", background, selection: null, saved: null };
  await expect.poll(() => paintedChoice(page)).toEqual(draft);
  return { settings, draft };
}

for (const size of [
  { ...WIDE, height: 720 },
  { ...PHONE, height: 640 },
]) {
  test.describe(`minimized draft at ${size.width} × ${size.height}`, () => {
    test.use(contextFor(size));

    test("#3384: message and sidebar preferences keep the draft painted until Cancel", async ({
      page,
    }) => {
      const { settings, draft } = await minimizedDraft(page, "#203040");
      const root = page.locator("html");
      await settings.getByRole("radio", { name: "Neutral" }).click();
      await expect(root).toHaveAttribute("data-bubbles", "neutral");
      expect(await paintedChoice(page)).toEqual(draft);
      await settings
        .getByRole("radiogroup", { name: "Sidebar pictures" })
        .getByRole("radio", { name: "Large" })
        .click();
      await expect(root).toHaveAttribute("data-sidebar-pictures", "large");
      expect(await paintedChoice(page)).toEqual(draft);
      await settings.getByRole("button", { name: "Use Ocean", exact: true }).click();
      await expect(panel(page).getByRole("status")).toHaveText("Finish editing Tide first.");
      expect(await paintedChoice(page)).toEqual(draft);
      await panel(page).getByRole("button", { name: "Cancel" }).click();
      await expect
        .poll(() => paintedChoice(page))
        .toEqual({ ...draft, palette: "clawtrate", background: "#101112" });
      await expect(root).toHaveAttribute("data-bubbles", "neutral");
      await expect(root).toHaveAttribute("data-sidebar-pictures", "large");
    });

    test("#3384: Duplicate leaves a changed draft painted and selects a copy past a clean panel", async ({
      page,
    }) => {
      const { settings, draft } = await minimizedDraft(page, "#234567");
      const duplicate = async () => {
        await settings.getByRole("button", { name: "Options for Ocean", exact: true }).click();
        await page.getByRole("menuitem", { name: "Duplicate" }).click();
        await expect(page.getByRole("menuitem", { name: "Duplicate" })).toHaveCount(0);
      };
      await duplicate();
      expect(await paintedChoice(page)).toEqual(draft);
      await expect(panel(page).getByRole("status")).toHaveText("Finish editing Tide first.");
      await expect(
        settings.getByRole("button", { name: "Use Ocean copy", exact: true }),
      ).toHaveCount(0);
      await panel(page).getByRole("button", { name: "Cancel" }).click();
      await expect
        .poll(() => paintedChoice(page))
        .toEqual({ ...draft, palette: "clawtrate", background: "#101112" });
      await shortcut(page);
      await minimize(page);
      await duplicate();
      await expect(panel(page)).toHaveCount(0);
      const copy = settings.getByRole("button", { name: "Use Ocean copy", exact: true });
      await expect(copy).toHaveAttribute("aria-pressed", "true");
      const { palette: id, background, selection } = await paintedChoice(page);
      expect(id).toMatch(/^custom-/);
      expect(background).toBe("#17212b");
      expect(JSON.parse(selection!)).toEqual({ light: id, dark: id });
    });
  });
}

test("#3384: Adjust checks for an unfinished draft before opening another editor", async ({
  page,
}) => {
  await enableExtended(page);
  const { settings, draft } = await minimizedDraft(page, "#234567");
  const adjust = settings.getByRole("button", { name: "Adjust", exact: true });
  await adjust.click();
  await expect(panel(page).getByRole("status")).toHaveText("Finish editing Tide first.");
  await expect(page.getByRole("dialog", { name: "Adjust theme" })).toHaveCount(0);
  expect(await paintedChoice(page)).toEqual(draft);
  await panel(page).getByRole("button", { name: "Cancel" }).click();
  await shortcut(page);
  await minimize(page);
  await adjust.click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Adjust theme" })).toBeVisible();
});

test("#3384: Set wallpaper locally keeps an unfinished edit and its preview", async ({ page }) => {
  const { settings, draft } = await minimizedDraft(page, "#234567");
  const picker = page.waitForEvent("filechooser");
  await settings.getByRole("button", { name: "Attach image" }).click();
  await (await picker).setFiles("assets/brand/logo.png");
  const install = settings.getByRole("button", { name: "Set wallpaper locally" });
  await install.click();
  await expect(panel(page).getByRole("status")).toHaveText("Finish editing Tide first.");
  expect(await paintedChoice(page)).toEqual(draft);
  await panel(page).getByRole("button", { name: "Cancel" }).click();
  await expect(install).toBeEnabled();
});

for (const size of [WIDE, PHONE]) {
  test.describe(`editing saved colors at ${size.name}`, () => {
    test.use(contextFor(size));
    const openTheme = async (page: Page, id: string) => {
      await page.addInitScript(
        (theme) =>
          localStorage.setItem("clawtrate.themes", JSON.stringify({ dark: theme, light: theme })),
        id,
      );
      await openFixture(page, SCENE);
      await shortcut(page);
      return panel(page);
    };
    for (const id of ["clawtrate", "iris"]) {
      test(`#3459: Simple follows edits and Reset on a copy of ${id}`, async ({ page }) => {
        const editor = await openTheme(page, id);
        const chips = editor.locator(".tc-chips span");
        const heading = editor.getByText("Worked out from these:", { exact: true });
        const iris = id === "iris";
        const names = iris ? [] : ["Cards and menus", "Muted text", "Your messages"];
        const advanced = () => editor.getByRole("radio", { name: "Advanced" }).click();
        const simple = () => editor.getByRole("radio", { name: "Simple" }).click();
        const check = async (labels: string[], count: number) => {
          await expect(chips).toHaveText(labels);
          await expect(heading).toHaveCount(labels.length ? 1 : 0);
          await expect(editor.getByText(`${count} more colors are set in Advanced.`)).toBeVisible();
        };
        await check(names, iris ? 5 : 2);
        await advanced();
        await editor.getByRole("searchbox").fill("Muted text");
        const row = editor.locator('[data-color="--text-muted"]');
        const reset = row.getByRole("button", { name: "Reset Muted text" });
        if (iris) await reset.click();
        await expect(row.locator("p").first()).toHaveText("From Background + Accent");
        await simple();
        await check(iris ? ["Muted text"] : names, iris ? 4 : 2);
        await advanced();
        await row.getByLabel("Muted text color").fill("#375293");
        await expect(row.locator("p").first()).toHaveText(
          "Set here · was from Background + Accent",
        );
        await simple();
        await check(
          names.filter((name) => name !== "Muted text"),
          iris ? 5 : 3,
        );
        await advanced();
        await reset.click();
        await simple();
        await check(iris ? ["Muted text"] : names, iris ? 4 : 2);
      });
    }
    test("#3438: Iris resets Muted text first to its own value then to Background + Accent", async ({
      page,
    }) => {
      const editor = await openTheme(page, "iris");
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await editor.getByRole("searchbox").fill("muted");
      const row = editor.locator('[data-color="--text-muted"]');
      const source = row.locator("p").first();
      const field = row.getByLabel("Muted text color", { exact: true });
      const reset = row.getByRole("button", { name: "Reset Muted text" });
      await expect(source).toHaveText("Set by this theme");
      const own = await field.inputValue();
      await field.fill("#88ddea");
      await expect(source).toHaveText("Set here · was set by this theme");
      await reset.click();
      await expect(source).toHaveText("Set by this theme");
      await expect(field).toHaveValue(own);
      await reset.click();
      await expect(source).toHaveText("From Background + Accent");
      await expect(field).not.toHaveValue(own);
      await expect(reset).toHaveCount(0);
    });
    test("#3438: Blossom shows Needs you and keeps both hidden secondary colors when saved", async ({
      page,
    }) => {
      const editor = await openTheme(page, "blossom");
      const blossom = THEMES.find((theme) => theme.id === "blossom")!;
      await expect(editor.getByLabel(/Secondary/)).toHaveCount(0);
      await editor.getByLabel("Accent color", { exact: true }).fill("#89bbff");
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await expect(editor.getByLabel(/Secondary/)).toHaveCount(0);
      await expect(editor.locator('[data-color="--accent"] p').first()).toHaveText(
        "Set here · was " + blossom.dark.accent,
      );
      await expect(editor.locator('[data-color="--warn"] p').first()).toHaveText(
        "Set by this theme",
      );
      await expect(editor.locator('[data-color="--warn-soft"] p').first()).toHaveText(
        "From Needs you",
      );
      await editor.getByRole("button", { name: "Light", exact: true }).click();
      await editor.getByRole("searchbox").fill("accent");
      await editor.getByLabel("Accent color", { exact: true }).fill("#443377");
      await editor.getByRole("button", { name: "Save theme" }).click();
      await expect(editor).toHaveCount(0);
      const saved = JSON.parse((await paintedChoice(page)).saved!)[0];
      expect(saved.dark).toMatchObject({ accent: "#89bbff", secondary: blossom.dark.second });
      expect(saved.light).toMatchObject({ accent: "#443377", secondary: blossom.light.second });
    });
  });
  test.describe(`editing colors at ${size.name}`, () => {
    test.use(contextFor(size));
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() =>
        localStorage.setItem(
          "clawtrate.themes",
          JSON.stringify({ dark: "moonrise", light: "moonrise" }),
        ),
      );
      await openFixture(page, SCENE);
      await shortcut(page);
    });
    const painted = (page: Page, key: string) =>
      page.evaluate(
        (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
        key,
      );
    test("#3438: Simple shows three swatch bars per full row and preserves added colors across an accent edit", async ({
      page,
    }) => {
      const editor = panel(page);
      const chips = editor.locator(".tc-chips span");
      await expect(editor.getByText("Worked out from these:", { exact: true })).toBeVisible();
      await expect(chips).toHaveCount(5);
      await expect(chips.first().locator("i")).toHaveCSS("height", "16px");
      await expect(chips.first().locator("i")).toHaveCSS("border-radius", "4px");
      const tops = await chips.evaluateAll((cells) =>
        cells.map((cell) => {
          const bar = cell.querySelector("i")!;
          const bounds = bar.getBoundingClientRect();
          const label = document.createRange();
          label.selectNodeContents(cell.lastChild!);
          return bounds.width === cell.getBoundingClientRect().width &&
            bounds.width > bounds.height &&
            bounds.bottom <= label.getBoundingClientRect().top &&
            getComputedStyle(bar).boxShadow.includes("1px inset")
            ? bounds.top
            : null;
        }),
      );
      expect(tops).not.toContain(null);
      expect(tops).toEqual([tops[0], tops[0], tops[0], tops[3], tops[3]]);
      expect(tops[3]).toBeGreaterThan(tops[0]!);
      expect(
        await editor.locator(".ap-name").evaluate((label) => {
          const text = document.createRange();
          text.selectNodeContents(label.firstChild!);
          const name = text.getBoundingClientRect();
          const input = label.querySelector("input")!.getBoundingClientRect();
          return name.right <= input.left && name.bottom > input.top && name.top < input.bottom;
        }),
      ).toBe(true);
      await expect(chips).toHaveText([
        "Sidebar",
        "Cards and menus",
        "Text",
        "Muted text",
        "Your messages",
      ]);
      await expect(editor.getByText(/set in Advanced/)).toHaveCount(0);
      await editor.getByLabel("Accent color").fill("#bbddff");
      await expect.poll(() => painted(page, "--bubble-user")).toBe("#bbddff");
      await expect(chips.nth(4).locator("i")).toHaveCSS("background-color", "rgb(187, 221, 255)");
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await editor.getByLabel("Sidebar color", { exact: true }).fill("#112233");
      await editor.getByRole("radio", { name: "Simple" }).click();
      await expect(editor.getByText("1 more color is set in Advanced.")).toBeVisible();
      await editor.getByLabel("Background color").fill("#192833");
      await expect.poll(() => painted(page, "--bg")).toBe("#192833");
      expect(await painted(page, "--bg-rail")).toBe("#112233");
      await editor.getByRole("button", { name: "Cancel" }).click();
      await expect.poll(() => palette(page)).toBe("moonrise");
    });

    test("#3438: Advanced filters the table, adjusts faint text and resets a translucent override", async ({
      page,
    }) => {
      const editor = panel(page);
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await expect(editor.locator(".tc-row")).toHaveCount(51);
      await expect(editor.locator(".tc-groups h3")).toHaveText([
        "Surfaces 10",
        "Text 3",
        "Accent 5",
        "Your messages 2",
        "Lines 2",
        "Buttons 5",
        "Status 6",
        "Changes 2",
        "Code 5",
        "Charts 8",
        "Shadows 3",
      ]);
      const filter = editor.getByRole("searchbox", { name: "Filter colors" });
      await filter.fill("lines");
      await expect(editor.locator(".tc-groups h3")).toHaveText(["Lines 2", "Changes 2"]);
      await filter.fill("same in every theme");
      const hover = editor.locator('[data-color="--bg-hover"]');
      await expect(hover).toContainText("Same in every theme");
      await expect(hover).toContainText("#ffffff· 6%");
      const original = await painted(page, "--bg-hover");
      await hover.getByRole("button", { name: "Hover opacity" }).click();
      const slider = hover.getByRole("slider");
      await slider.press("ArrowLeft");
      await expect.poll(() => painted(page, "--bg-hover")).toBe("#ffffff0d");
      await expect(hover).toContainText("Set here · was the same in every theme");
      await slider.press("Escape");
      await expect(slider).toHaveCount(0);
      await hover.getByRole("button", { name: "Reset Hover" }).click();
      await expect.poll(() => painted(page, "--bg-hover")).toBe(original);
      await filter.fill("faint");
      const faint = editor.locator('[data-color="--text-faint"]');
      await faint.getByLabel("Faint text color").fill("#11132b");
      await expect(faint).toContainText("Set here · was from Muted text");
      await expect(faint).toContainText("Adjusted to stay readable");
      const adjusted = await painted(page, "--text-faint");
      expect(adjusted).not.toBe("#11132b");
      await expect(faint.locator("code")).toHaveText(adjusted);
      await filter.press("Escape");
      await expect(filter).toHaveValue("");
      await editor.getByRole("button", { name: "Cancel" }).click();
      await expect.poll(() => palette(page)).toBe("moonrise");
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await expect(editor.getByRole("radio", { name: "Advanced" })).toBeChecked();
      await expect.poll(() => painted(page, "--text-faint")).toBe(adjusted);
      await editor.getByRole("button", { name: "Save theme" }).click();
      await expect(editor).toHaveCount(0);
      const saved = JSON.parse((await paintedChoice(page)).saved!)[0];
      expect(saved.dark.tokens).toEqual({ "--text-faint": "#11132b" });
      expect(saved.light.tokens).toBeUndefined();
    });
  });
}

test.describe("Advanced on a phone", () => {
  test.use(contextFor(PHONE));
  test("#3438: only the mode and filter stay pinned as the name and appearance scroll out", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    await shortcut(page);
    const sheet = panel(page);
    const mode = sheet.getByRole("radio", { name: "Advanced" });
    await mode.click();
    const filter = sheet.getByRole("searchbox");
    await expect(filter).toBeInViewport();
    await settled(page);
    const height = async () => sheet.evaluate((el) => el.getBoundingClientRect().height);
    const before = await height();
    await sheet
      .locator('[data-color="--bg-code"]')
      .evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await expect(sheet.getByLabel("Theme name")).not.toBeInViewport();
    await expect(sheet.getByRole("group", { name: "Appearance to edit" })).not.toBeInViewport();
    await expect(mode).toBeInViewport({ ratio: 1 });
    await expect(filter).toBeInViewport({ ratio: 1 });
    expect(await height()).toBe(before);
    await filter.fill("Faint text");
    // Faint text, and Comments, whose line names it.
    await expect(sheet.locator(".tc-row")).toHaveCount(2);
    expect(await height()).toBe(before);
  });
});

// Exercise the panel's real button with the app's disabled rules. Read both the
// resolved label and the composited fill before returning it to its normal state.
const disabledButton = (editor: Locator) =>
  editor
    .getByRole("button", { name: "Cancel", exact: true })
    .evaluate((element: HTMLButtonElement) => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      const hex = (color: string) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return (
          "#" +
          Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (c) =>
            c.toString(16).padStart(2, "0"),
          ).join("")
        );
      };
      element.disabled = true;
      try {
        const style = getComputedStyle(element);
        const token = (key: string) => style.getPropertyValue(key).trim();
        return {
          label: hex(style.color),
          fill: hex(style.backgroundColor),
          dedicated: token("--button-disabled-label"),
          muted: token("--text-muted"),
          bubble: token("--bg-bubble"),
          text: token("--text"),
        };
      } finally {
        element.disabled = false;
      }
    });

for (const mode of ["dark", "light"] as const) {
  test.describe(`Advanced sources and disabled buttons in ${mode}`, () => {
    test.use(contextFor(WIDE, mode));
    for (const id of ["iris", "ocean", "grove", "ember", "blossom"]) {
      test(`#3438: Cards and menus names Background through an edit and two resets in ${id}`, async ({
        page,
      }) => {
        await page.addInitScript(
          (theme) =>
            localStorage.setItem("clawtrate.themes", JSON.stringify({ dark: theme, light: theme })),
          id,
        );
        await openFixture(page, SCENE, mode);
        await shortcut(page);
        const editor = panel(page);
        await editor.getByRole("radio", { name: "Advanced" }).click();
        await editor.getByRole("searchbox").fill("Cards and menus");
        const row = editor.locator('[data-color="--bg-raised"]');
        const source = row.locator("p").first();
        const reset = row.getByRole("button", { name: "Reset Cards and menus" });
        await expect(source).toHaveText("Set by this theme + Background");
        const original = await row.locator("code").innerText();
        await row
          .getByLabel("Cards and menus color", { exact: true })
          .fill(mode === "dark" ? "#112233" : "#f0ecdf");
        await expect(source).toHaveText("Set here · was set by this theme + Background");
        await reset.click();
        await expect(source).toHaveText("Set by this theme + Background");
        await expect(row.locator("code")).toHaveText(original);
        await reset.click();
        await expect(source).toHaveText("From Background + Accent");
        await expect(reset).toHaveCount(0);
      });
    }

    test("#3438 #3447: edited themes keep disabled button labels readable while untouched themes keep Muted text", async ({
      page,
    }) => {
      await openFixture(page, SCENE, mode);
      await shortcut(page);
      const editor = panel(page);
      await editor.getByRole("radio", { name: "Advanced" }).click();
      const before = await disabledButton(editor);
      expect(before.dedicated).toBe("");
      expect(before.label).toBe(before.muted);
      for (const [name, color] of [
        ["Background", mode === "dark" ? "#ffffff" : "#000000"],
        ["Sidebar", "#345678"],
        ["Text", "#000000"],
        ["Text", "#ffffff"],
        ["Muted text", "#000000"],
        ["Accent", "#654321"],
        ["Cards and menus", "#123456"],
        ["Bot messages", mode === "dark" ? "#ffffff" : "#000000"],
      ] as const) {
        await editor.getByRole("searchbox").fill(name);
        await editor.getByLabel(name + " color", { exact: true }).fill(color);
        const reset = editor.getByRole("button", { name: "Reset " + name, exact: true });
        await expect(editor.getByText(/^Set here/)).toHaveCount(1);
        const painted = await disabledButton(editor);
        const fill = rgbOf(painted.fill);
        const expected = rgbOf(mix(painted.bubble, painted.text, 0.1));
        // The browser can round a half channel either way when resolving color-mix.
        for (const channel of ["r", "g", "b"] as const)
          expect(Math.abs(fill[channel] - expected[channel]), name).toBeLessThanOrEqual(1);
        if (name === "Cards and menus") {
          expect(painted.dedicated, `${name} ${color}`).toBe("");
          expect(painted.label, `${name} ${color}`).toBe(painted.muted);
        } else {
          expect(
            contrastOf(painted.label, painted.fill),
            `${name} ${color}`,
          ).toBeGreaterThanOrEqual(4.5);
          const needsLift =
            name === "Bot messages" ||
            contrastOf(painted.muted, mix(painted.bubble, painted.text, 0.1)) < 4.5;
          if (needsLift) {
            expect(painted.label, `${name} ${color}`).toBe(painted.dedicated);
          } else {
            expect(painted.dedicated, `${name} ${color}`).toBe("");
            expect(painted.label, `${name} ${color}`).toBe(painted.muted);
          }
        }
        await reset.click();
        await expect.poll(() => disabledButton(editor)).toEqual(before);
      }
    });

    if (mode === "dark") {
      test("#3447: editing Background or Text keeps a standard button readable at rest, hovered and disabled", async ({
        page,
      }) => {
        await openFixture(
          page,
          "scene=load-failed&bot=otto&task=agent:otto:dns-blocklist&panel=closed",
          mode,
        );
        await shortcut(page);
        const editor = panel(page);
        await editor.getByRole("radio", { name: "Advanced" }).click();
        const button = page.getByRole("button", { name: "Try again" });
        await expect(button).toBeVisible();
        const readButton = (disabled = false) =>
          button.evaluate((element: HTMLButtonElement, isDisabled: boolean) => {
            const ctx = document.createElement("canvas").getContext("2d")!;
            const hex = (color: string) => {
              ctx.clearRect(0, 0, 1, 1);
              ctx.fillStyle = color;
              ctx.fillRect(0, 0, 1, 1);
              return (
                "#" +
                Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (c) =>
                  c.toString(16).padStart(2, "0"),
                ).join("")
              );
            };
            const was = element.disabled;
            if (isDisabled) element.disabled = true;
            try {
              const style = getComputedStyle(element);
              return {
                label: hex(style.color),
                fill: hex(style.backgroundColor),
                hover: element.matches(":hover"),
              };
            } finally {
              element.disabled = was;
            }
          }, disabled);
        for (const [name, color] of [
          ["Background", "#ffffff"],
          ["Text", "#000000"],
          ["Text", "#ffffff"],
        ] as const) {
          await editor.getByRole("searchbox").fill(name);
          await editor.getByLabel(name + " color", { exact: true }).fill(color);
          const reset = editor.getByRole("button", { name: "Reset " + name, exact: true });
          await expect(editor.getByText(/^Set here/)).toHaveCount(1);
          await page.mouse.move(0, 0);
          const rest = await readButton();
          expect(rest.hover).toBe(false);
          expect(contrastOf(rest.label, rest.fill), `${name} ${color} rest`).toBeGreaterThanOrEqual(
            4.5,
          );
          await button.hover();
          const hovered = await readButton();
          expect(hovered.hover).toBe(true);
          expect(
            contrastOf(hovered.label, hovered.fill),
            `${name} ${color} hover`,
          ).toBeGreaterThanOrEqual(4.5);
          const disabled = await readButton(true);
          expect(
            contrastOf(disabled.label, disabled.fill),
            `${name} ${color} disabled`,
          ).toBeGreaterThanOrEqual(4.5);
          await reset.click();
        }
      });
    }
  });
}

for (const mode of ["dark", "light"] as const) {
  test.describe(`main button contrast in ${mode}`, () => {
    test.use(contextFor(WIDE, mode));
    for (const choice of ["fill", "label", "fill and label"] as const) {
      test(`#3438: Save theme keeps its custom ${choice} readable at rest, focused, hovered and pressed`, async ({
        page,
      }) => {
        await openFixture(page, SCENE, mode);
        await shortcut(page);
        const editor = panel(page);
        await editor.getByRole("radio", { name: "Advanced" }).click();
        await editor.getByRole("searchbox").fill("main buttons");
        if (choice !== "label") {
          await editor
            .getByLabel("Main buttons color", { exact: true })
            .fill(mode === "dark" ? "#767676" : "#737373");
        }
        if (choice !== "fill") {
          await editor
            .getByLabel("Text on main buttons color", { exact: true })
            .fill(choice === "label" ? "#777777" : mode === "dark" ? "#000000" : "#ffffff");
        }
        const save = editor.getByRole("button", { name: "Save theme" });
        await expect(save).toBeEnabled();
        await expect.poll(() => palette(page)).toBe("preview");
        await page.mouse.move(0, 0);
        const check = async (state: string) => {
          const result = await save.evaluate((button) => {
            // Resolve computed color-mix() and rgb() to the same eight-bit sRGB channels.
            const ctx = document.createElement("canvas").getContext("2d")!;
            const luminance = (color: string) => {
              ctx.fillStyle = color;
              ctx.fillRect(0, 0, 1, 1);
              const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (channel) => {
                const c = channel / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
            };
            const { color, backgroundColor } = getComputedStyle(button);
            const a = luminance(color);
            const b = luminance(backgroundColor);
            return {
              color,
              backgroundColor,
              ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
              hover: button.matches(":hover"),
              pressed: button.matches(":active"),
            };
          });
          expect(result.hover).toBe(state === "hovered" || state === "pressed");
          expect(result.pressed).toBe(state === "pressed");
          expect
            .soft(result.ratio, `${state}: ${result.color} on ${result.backgroundColor}`)
            .toBeGreaterThanOrEqual(4.5);
        };
        await check("at rest");
        await save.focus();
        await expect(save).toBeFocused();
        await check("focused");
        await save.hover();
        await check("hovered");
        await page.mouse.down();
        await check("pressed");
        await page.mouse.move(0, 0);
        await page.mouse.up();
      });
    }
  });
}

const button = (where: Page | Locator, name: string) =>
  where.getByRole("button", { name, exact: true });
const studio = (page: Page) => page.getByRole("region", { name: "Studio", exact: true });
const composer = (page: Page) => page.getByTestId("composer-input");
const reply = (page: Page) => page.getByTestId("theme-exchange").last();
const finishDesign = (page: Page, refine = false) =>
  page.evaluate(
    (value) =>
      (
        window as unknown as { clawtrateDesigner: { answer(value: unknown): void } }
      ).clawtrateDesigner.answer(value),
    refine
      ? {
          ...MIDNIGHT,
          ...interfaceDesign,
          art: undefined,
          name: "Dawn",
          dark: { ...MIDNIGHT.dark, sidebar: "#05080f" },
        }
      : MIDNIGHT,
  );
const sendTheme = async (page: Page, line: string) => {
  await composer(page).fill(line);
  await composer(page).press("Enter");
};
const savePanel = async (page: Page) => {
  await button(panel(page), "Save theme").click();
  await expect(panel(page)).toHaveCount(0);
};
async function saveTide(page: Page) {
  await shortcut(page);
  await panel(page).getByLabel("Theme name").fill("Tide");
  await savePanel(page);
}
async function editTide(page: Page, minimized: boolean) {
  await shortcut(page);
  await panel(page).getByLabel("Theme name").fill("Tide");
  await panel(page).getByLabel("Background color").fill("#203040");
  if (minimized) await minimize(page);
  await expect
    .poll(() => paintedChoice(page))
    .toMatchObject({ palette: "preview", background: "#203040" });
  return paintedChoice(page);
}

for (const size of [
  { ...WIDE, height: 720 },
  { ...PHONE, height: 640 },
]) {
  for (const minimized of [false, true]) {
    test.describe(`protecting a draft ${minimized ? "minimized" : "open"} at ${size.width}`, () => {
      test.use(contextFor(size));
      test("#3435: /theme keeps the command and refuses changes while read-only commands still work", async ({
        page,
      }) => {
        await openFixture(page, SCENE);
        await saveTide(page);
        const settings = await appearance(page);
        await button(settings, "Use Ocean").click();
        await escapeSettings(page);
        const before = await editTide(page, minimized);
        for (const [words, answer] of [
          ["list", "Tide"],
          ["current", "Ocean uses"],
        ] as const) {
          await sendTheme(page, "/theme " + words);
          await expect(composer(page)).toHaveValue("");
          await expect(reply(page)).toContainText(answer);
        }
        await sendTheme(page, "/theme");
        await expect(button(settings, "Add theme")).toBeVisible();
        await escapeSettings(page);
        for (const words of [
          "reset",
          "Tide",
          "light",
          "dark",
          "system",
          "undo",
          "a midnight sky",
        ]) {
          const line = "/theme " + words;
          const count = await page.getByTestId("theme-exchange").count();
          await sendTheme(page, line);
          await expect(page.getByTestId("theme-exchange")).toHaveCount(count + 1);
          await expect(reply(page).getByRole("alert")).toHaveText("Finish editing Tide first.");
          await expect(composer(page)).toHaveValue(line);
          expect(await paintedChoice(page)).toEqual(before);
        }
        if (minimized) await pill(page).click();
        await button(panel(page), "Cancel").click();
        await shortcut(page);
        if (minimized) await minimize(page);
        await sendTheme(page, "/theme reset");
        await expect(panel(page)).toHaveCount(0);
        await expect(composer(page)).toHaveValue("");
        await expect
          .poll(() => paintedChoice(page))
          .toMatchObject({ palette: "clawtrate", background: "#101112", saved: before.saved });
        await appearance(page);
        await button(settings, "Add theme").click();
        await panel(page).getByLabel("Background color").fill("#203040");
        if (minimized) await minimize(page);
        await button(settings, "Add theme").focus();
        await escapeSettings(page);
        await sendTheme(page, "/theme Tide");
        await expect(reply(page).getByRole("alert")).toHaveText(
          "Finish editing your new theme first.",
        );
        await expect(composer(page)).toHaveValue("/theme Tide");
        await expect
          .poll(() => paintedChoice(page))
          .toMatchObject({ palette: "preview", background: "#203040", saved: before.saved });
      });

      for (const kind of ["Studio", "refinement", "chat"] as const) {
        test(`#3435: a late ${kind} answer saves separately and can be undone without losing the draft`, async ({
          page,
        }) => {
          await openFixture(page, SCENE);
          const chat = kind === "chat";
          const refine = kind === "refinement";
          const card = studio(page);
          const ask = async () => {
            const field = card.getByRole("textbox", { name: "Describe a theme" });
            await field.fill("a midnight sky");
            await field.press("Enter");
            await expect(button(card, "Stop creating theme")).toBeVisible();
          };
          if (chat) {
            await sendTheme(page, "/theme a midnight sky");
            await expect(button(page, "Stop creating theme")).toBeVisible();
          } else {
            await appearance(page);
            if (refine) {
              await ask();
              await finishDesign(page);
              await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
            }
            await ask();
          }
          const before = await editTide(page, minimized);
          await finishDesign(page, refine);
          const name = refine ? "Dawn" : "Midnight Gold";
          const result = chat ? reply(page) : card;
          await expect(button(page, "Stop creating theme")).toHaveCount(0);
          await expect(
            result.getByText(`Saved ${name}. Finish editing Tide to switch to it.`, {
              exact: true,
            }),
          ).toBeVisible();
          const { saved, ...after } = await paintedChoice(page);
          expect(after).toMatchObject({
            selection: before.selection,
            palette: "preview",
            background: "#203040",
          });
          const [added, ...rest] = JSON.parse(saved!);
          expect(added).toMatchObject({
            name,
            dark: { background: "#101828", sidebar: refine ? "#05080f" : "#0b1220" },
          });
          expect(rest).toEqual(JSON.parse(before.saved ?? "[]"));
          const undo = button(result, chat ? "Undo creating " + name : "Undo new theme");
          await expect(undo).toBeVisible();
          // The floating panel can cover this button. Use the keyboard.
          await undo.press("Enter");
          await expect
            .poll(() => paintedChoice(page))
            .toMatchObject({
              selection: before.selection,
              palette: "preview",
              background: "#203040",
            });
          expect(JSON.parse((await paintedChoice(page)).saved ?? "[]")).toEqual(rest);
        });
      }

      test("#3435: a Studio design saved during an edit can be picked after closing the panel", async ({
        page,
      }) => {
        await openFixture(page, SCENE);
        const settings = await appearance(page);
        const field = studio(page).getByRole("textbox", { name: "Describe a theme" });
        await field.fill("a midnight sky");
        await field.press("Enter");
        await expect(button(studio(page), "Stop creating theme")).toBeVisible();
        const before = await editTide(page, minimized);
        await finishDesign(page);
        const use = button(settings, "Use Midnight Gold");
        await expect(use).toHaveAttribute("aria-pressed", "false");
        expect(await paintedChoice(page)).toMatchObject({
          selection: before.selection,
          palette: "preview",
          background: "#203040",
        });
        if (minimized) {
          await pill(page).click();
          await savePanel(page);
        } else await button(panel(page), "Cancel").click();
        await use.click();
        await expect(use).toHaveAttribute("aria-pressed", "true");
        await expect.poll(() => paintedChoice(page)).toMatchObject({ background: "#101828" });
        const { selection, saved } = await paintedChoice(page);
        const id = JSON.parse(saved!).find((t: { name: string }) => t.name === "Midnight Gold").id;
        expect(JSON.parse(selection!)).toEqual({ dark: id, light: id });
      });

      for (const action of ["changed", "removed"] as const) {
        test(`#3435: a theme ${action} in another window becomes a copy on Save, even after discard and Undo`, async ({
          page,
          context,
        }) => {
          await page.clock.install({ time: NOW });
          await openFixture(page, SCENE);
          await saveTide(page);
          const other = await context.newPage();
          await openFixture(other, SCENE);
          const settings = await appearance(other);
          if (!minimized) await appearance(page);
          await editTide(page, false);
          const editor = panel(page);
          await editor.getByRole("radio", { name: "Advanced" }).click();
          await editor.getByRole("searchbox").fill("Fields");
          await editor.getByLabel("Fields color", { exact: true }).fill("#152535");
          if (minimized) await minimize(page);
          await button(settings, "Use Ocean").click();
          const ocean = await paintedChoice(other);
          await expect
            .poll(() => paintedChoice(page))
            .toEqual({ ...ocean, palette: "preview", background: "#203040" });
          if (action === "changed") {
            await button(settings, "Use Tide").click();
            await shortcut(other);
            await panel(other).getByLabel("Theme name").fill("Tide B");
            await panel(other).getByLabel("Background color").fill("#302018");
            await savePanel(other);
          } else {
            await button(settings, "Options for Tide").click();
            await other.getByRole("menuitem", { name: "Delete theme", exact: true }).click();
            await expect(button(settings, "Use Tide")).toHaveCount(0);
          }
          const previous = await paintedChoice(other);
          await expect
            .poll(() => paintedChoice(page))
            .toEqual({ ...previous, palette: "preview", background: "#203040" });
          if (minimized) await pill(page).click();
          await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
          if (minimized) {
            await button(panel(page), "Cancel").click();
            await notice(page).getByRole("button", { name: "Undo" }).click();
            await expect(editor.getByRole("radio", { name: "Advanced" })).toBeChecked();
            await expect(editor.getByRole("searchbox")).toHaveValue("Fields");
          }
          await savePanel(page);
          const { background, palette, selection, saved } = await paintedChoice(page);
          const [copy, ...rest] = JSON.parse(saved!);
          expect(copy).toMatchObject({
            name: "Tide copy",
            dark: { background: "#203040", tokens: { "--bg-inset": "#152535" } },
          });
          await expect(page.locator("html")).toHaveCSS("--bg-inset", "#152535");
          expect(rest).toEqual(JSON.parse(previous.saved ?? "[]"));
          expect(background).toBe("#203040");
          expect(palette).toBe(copy.id);
          // Removed, it was no longer the theme for Light either: Ocean is, and stays (#6920).
          const light = action === "changed" ? copy.id : "ocean";
          expect(JSON.parse(selection!)).toEqual({ light, dark: copy.id });
          const line = page.getByText(
            `Tide was ${action} in another window, so this was saved as Tide copy.`,
            { exact: true },
          );
          await expect(line).toBeVisible();
          expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          await expect(button(settings, "Use Tide copy")).toHaveAttribute("aria-pressed", "true");
        });
      }
    });
  }
}

test.describe("one opacity step in a dark Clawtrate copy", () => {
  test.use(contextFor(WIDE, "dark"));
  for (const [name, key, value] of [
    ["Border", "--border", "#ffffff1a"],
    ["Button outline", "--button-line", "#00000003"],
  ] as const) {
    test(`#3438: increasing ${name} opacity changes only that color`, async ({ page }) => {
      await openFixture(page, SCENE, "dark");
      await shortcut(page);
      const editor = panel(page);
      await editor.getByRole("radio", { name: "Advanced" }).click();
      await editor.getByRole("searchbox").fill(name);
      await editor.getByRole("button", { name: name + " opacity", exact: true }).click();
      const colors = () =>
        page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          return Object.fromEntries(
            Array.from(root)
              .filter((name) => name.startsWith("--"))
              .map((name) => [name, root.getPropertyValue(name).trim()]),
          );
        });
      const before = await colors();
      expect(before[key]).toBe(key === "--border" ? "#ffffff18" : "transparent");
      await editor.getByRole("slider").press("ArrowRight");
      await expect.poll(async () => (await colors())[key]).toBe(value);
      expect(await colors()).toEqual({ ...before, [key]: value });
      await editor.getByRole("button", { name: "Reset " + name, exact: true }).click();
      await expect.poll(colors).toEqual(before);
    });
  }
});

for (const mode of ["dark", "light"] as const) {
  test.describe(`imported color opacity in ${mode}`, () => {
    test.use(contextFor(WIDE, mode));
    for (const alpha of ["80", "00", "ff", ""]) {
      test(`#3438: Iris Cards and menus #101010${alpha} keeps its source through an RGB edit, save and Reset`, async ({
        page,
      }) => {
        const suffix = alpha === "80" || alpha === "00" ? " + Background" : "";
        const saved = "Set by this theme" + suffix;
        const changed = "Set here" + suffix + " · was set by this theme" + suffix;
        const iris = THEMES.find((item) => item.id === "iris")!;
        const file = themeFileText(
          {
            ...iris,
            name: "Violet",
            [mode]: { ...iris[mode], tokens: { "--bg-raised": "#101010" + alpha } },
          },
          mode,
        );
        await openFixture(page, SCENE, mode);
        const settings = await appearance(page);
        await settings.getByRole("button", { name: "Import theme" }).click();
        const dialog = page.getByRole("dialog", { name: "Import theme" });
        await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(file);
        await dialog.getByRole("button", { name: "Import and apply" }).click();
        await expect(dialog).toHaveCount(0);
        const editor = panel(page);
        const row = editor.locator('[data-color="--bg-raised"]');
        const source = row.locator("p").first();
        const field = row.getByLabel("Cards and menus color", { exact: true });
        const reset = row.getByRole("button", { name: "Reset Cards and menus" });
        const open = async () => {
          await shortcut(page);
          await editor.getByRole("radio", { name: "Advanced" }).click();
          await editor.getByRole("searchbox").fill("Cards and menus");
          await expect(source).toHaveText(saved);
        };
        await open();
        if (mode === "dark" && alpha === "80")
          await expect(row.locator("code")).toHaveText("#16141c");
        await field.fill("#202020");
        await expect(source).toHaveText(changed);
        await editor.getByRole("button", { name: "Save theme" }).click();
        await expect(editor).toHaveCount(0);
        expect(JSON.parse((await paintedChoice(page)).saved!)[0][mode].tokens["--bg-raised"]).toBe(
          "#202020" + alpha,
        );
        await open();
        await expect(field).toHaveValue("#202020");
        await field.fill("#101010");
        await expect(source).toHaveText(changed);
        if (mode === "dark" && alpha === "80")
          await expect(row.locator("code")).toHaveText("#16141c");
        await reset.click();
        await expect(field).toHaveValue("#202020");
        await expect(source).toHaveText(saved);
        await reset.click();
        await expect(source).toHaveText("Set by this theme + Background");
        await reset.click();
        await expect(source).toHaveText("From Background + Accent");
        await expect(reset).toHaveCount(0);
      });
    }
  });
}

test.describe("see-through label colors", () => {
  test.use(contextFor(WIDE, "dark"));
  for (const [key, name, fill] of [
    ["--accent-on", "Text on accent", "Accent"],
    ["--bubble-user-text", "Text in your messages", "Your messages"],
    ["--text-inverse", "Text on main buttons", "Main buttons"],
  ] as const) {
    test(`#3452: ${name} names its fill while editing and after reopening`, async ({ page }) => {
      const iris = THEMES.find((item) => item.id === "iris")!;
      const record = savedRecord({
        ...iris,
        id: "custom-1234567890abcdef",
        name: "Violet",
        dark: { ...iris.dark, tokens: { [key]: "#10101080" } },
      });
      await page.addInitScript((theme) => {
        localStorage.setItem("clawtrate.saved-themes", JSON.stringify([theme]));
        localStorage.setItem(
          "clawtrate.themes",
          JSON.stringify({ dark: theme.id, light: theme.id }),
        );
      }, record);
      await openFixture(page, SCENE, "dark");
      const editor = panel(page);
      const source = editor.locator(`[data-color="${key}"] p`).first();
      const open = async () => {
        await shortcut(page);
        await editor.getByRole("radio", { name: "Advanced" }).click();
        await editor.getByRole("searchbox").fill(name);
        await expect(source).toHaveText("Set by this theme + " + fill);
      };
      await open();
      const field = editor.getByLabel(name + " color", { exact: true });
      await field.fill("#202020");
      await expect(source).toHaveText(`Set here + ${fill} · was set by this theme + ${fill}`);
      await editor.getByRole("button", { name: "Save theme" }).click();
      await expect(editor).toHaveCount(0);
      await open();
      await expect(field).toHaveValue("#202020");
    });
  }
});
