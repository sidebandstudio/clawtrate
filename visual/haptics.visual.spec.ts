// Trackpad feedback, as a Mac's host is asked for it: each moment the views hand the bridge, counted
// through the fixture's stand-in for it. The Quality scale gives one step per stop, by key or by a
// pointer however far it moves; a bot's row dragged lifts once, steps once at each place it passes and
// returns once when let go there, and Escape puts it back with no return; ⌘B's fold is a step.
// Reduced motion keeps every one of them: feedback moves nothing on screen. No picture is taken.
import { fullDesign, interfaceDesign } from "../packages/ui/test/studio-design.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  openFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";
import { pickFrom } from "../e2e/pick-from.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

type Felt = { clawtrateHaptics: string[] };
/** The moments handed to the host since the last `forget`. */
const felt = (page: Page) => page.evaluate(() => [...(window as unknown as Felt).clawtrateHaptics]);
const forget = (page: Page) =>
  page.evaluate(() => void ((window as unknown as Felt).clawtrateHaptics.length = 0));

const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
/** The rows standing away from their places, the one in hand left out. */
const madeRoom = (page: Page) =>
  page
    .locator("[data-drag-item]:not([data-dragged])")
    .evaluateAll((rows) => rows.filter((row) => (row as HTMLElement).style.transform).length);
const listOrder = (page: Page) =>
  page.locator(".rail-roster > .bot-group > .bot-head > .bot .bot-name").allTextContents();

/**
 * A row pressed at its middle and taken up: moved past the few pixels a press moves before it
 * drags. Taking it up ends any glide the last drop started, so the rows stand in their places.
 */
async function lift(page: Page, row: Locator) {
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 8, { steps: 2 });
  await expect(page.locator("[data-dragged]")).toHaveCount(1);
}

/** The pointer moved, in steps, to the middle of a row: over its place and no other. */
async function over(page: Page, row: Locator) {
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test.describe(`trackpad feedback, motion ${reducedMotion}`, () => {
    test.use({ ...contextFor(WIDE, "dark"), reducedMotion });

    test("Adjust steps on every value press and confirms only a changed save", async ({ page }) => {
      await enableExtended(page);
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
      await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
      const adjust = page.getByRole("button", { name: "Adjust", exact: true });
      const sheet = page.getByRole("dialog", { name: "Adjust theme" });
      const press = (name: string) => sheet.getByRole("button", { name, exact: true }).click();

      await adjust.click();
      await press("Scene");
      await forget(page);
      for (const value of ["Quiet", "Quiet"]) {
        await press(value);
        expect.soft(await felt(page), value).toEqual(["align"]);
        await forget(page);
      }
      await press("Interface");
      await forget(page);
      for (const value of ["Mono", "Soft", "Compact", "Glass", "Framed", "Tint"]) {
        await press(value);
        expect.soft(await felt(page), value).toEqual(["align"]);
        await forget(page);
      }
      await press("Cancel");
      await adjust.click();
      await press("Done");
      expect(await felt(page)).toEqual([]);

      for (const [value, save] of [
        ["Airy", "Save copy"],
        ["Compact", "Save"],
      ] as const) {
        await adjust.click();
        await press(value);
        await forget(page);
        await press(save);
        await expect(sheet).toHaveCount(0);
        expect.soft(await felt(page), save).toEqual(["confirm"]);
      }
    });

    test("Scene steps on each layout choice, never on a tab, the crop or Reset crop", async ({
      page,
    }) => {
      await enableExtended(page);
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
      await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
      const sheet = page.getByRole("dialog", { name: "Adjust theme" });
      const choose = (row: string, value: string) =>
        sheet
          .getByRole("group", { name: row, exact: true })
          .getByRole("button", { name: value, exact: true })
          .click();
      const step = async (what: string, felt_: string[], act: () => Promise<unknown>) => {
        await forget(page);
        await act();
        expect.soft(await felt(page), what).toEqual(felt_);
      };

      await page.getByRole("button", { name: "Adjust", exact: true }).click();
      const tab = (name: string) => sheet.getByRole("button", { name, exact: true }).click();
      await step("Scene tab", [], () => tab("Scene"));
      await step("Framing", ["align"], () => choose("Framing", "Left"));
      await step("Composition", ["align"], () => choose("Composition", "Wide"));
      await step("Atmosphere", ["align"], () =>
        pickFrom(sheet.getByRole("button", { name: /^Atmosphere: / }), "Petals"),
      );
      await step("Motion", ["align"], () => choose("Motion", "Lively"));
      await step("Light", ["align"], () => choose("Light", "Glints"));
      await step("Wallpaper", ["align"], () => choose("Wallpaper", "Vivid"));
      await step("crop opened", [], () => sheet.getByText("Fine-tune the crop").click());
      await step("crop slider", [], () =>
        sheet.getByRole("slider", { name: "Vertical focus" }).fill("60"),
      );
      await step("Reset crop", [], () => tab("Reset crop"));
      await step("Interface tab", [], () => tab("Interface"));
      await step("Headings", ["align"], () => choose("Headings", "Serif"));
      await step("Motif", ["align"], () =>
        pickFrom(sheet.getByRole("button", { name: /^Motif: / }), "Leaf"),
      );
      await step("Edges", ["align"], () => choose("Edges", "Etched"));
      await step("Message box", ["align"], () => choose("Message box", "Glow"));
      await step("Save copy", ["confirm"], async () => {
        await tab("Save copy");
        await expect(sheet).toHaveCount(0);
      });
    });

    test("Extended gives one step in each direction after stopping a design", async ({ page }) => {
      await enableExtended(page);
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
      await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
      const toggle = page.getByRole("switch", { name: "Extended theme" });
      const prompt = page.getByRole("textbox", { name: "Describe a theme" });
      for (const next of [false, true]) {
        await prompt.fill("a quiet shoreline");
        await prompt.press("Enter");
        await expect(page.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
        await forget(page);
        await toggle.click();
        await expect(page.getByText("Stopped designing the theme")).toBeVisible();
        await expect(toggle).toBeChecked({ checked: next });
        expect(await felt(page)).toEqual(["align"]);
      }
    });

    test("the Quality scale gives one step for each stop, by key and by a pointer's drag", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
      await page.keyboard.press("ControlOrMeta+,");
      await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
      const card = page.getByRole("region", { name: "Studio", exact: true });
      const scale = card.getByRole("slider", { name: "Quality", exact: true });
      await expect(scale).toHaveAttribute("aria-valuetext", "High effort");
      await forget(page);

      await scale.focus();
      for (const name of ["Medium effort", "Low effort", "Low effort"]) {
        await page.keyboard.press("ArrowLeft");
        await expect(scale).toHaveAttribute("aria-valuetext", name);
      }
      // Two stops moved; the third press, at the end, moved nothing.
      expect(await felt(page)).toEqual(["align", "align"]);

      // Pressed at its low end and dragged a pixel at a time to its high end: four stops.
      await forget(page);
      const box = (await scale.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + 1, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 1, y, { steps: Math.round(box.width) });
      await page.mouse.up();
      await expect(scale).toHaveAttribute("aria-valuetext", "Max effort");
      expect(await felt(page)).toEqual(["align", "align", "align", "align"]);
    });

    test("a bot's row dragged lifts once, steps at each place it passes, and returns once let go there", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}`);
      await expect
        .poll(() => listOrder(page))
        .toEqual([
          "Otto",
          "Juniper",
          "Marlow",
          "Pip",
          "Quartermaster of the Family Calendar and Errands",
        ]);
      await forget(page);

      // Pip, up past Marlow and Juniper, one place at a time, and let go.
      await lift(page, bot(page, "Pip"));
      await over(page, bot(page, "Marlow"));
      await expect.poll(() => madeRoom(page)).toBe(1);
      await over(page, bot(page, "Juniper"));
      await expect.poll(() => madeRoom(page)).toBe(2);
      await page.mouse.up();
      await expect
        .poll(() => listOrder(page))
        .toEqual([
          "Otto",
          "Pip",
          "Juniper",
          "Marlow",
          "Quartermaster of the Family Calendar and Errands",
        ]);
      expect(await felt(page)).toEqual(["lift", "align", "align", "return"]);

      // Marlow, up one place, then Escape: put back where it was, with no return.
      await forget(page);
      await lift(page, bot(page, "Marlow"));
      await over(page, bot(page, "Juniper"));
      await expect.poll(() => madeRoom(page)).toBe(1);
      await page.keyboard.press("Escape");
      await expect(page.locator("[data-dragged]")).toHaveCount(0);
      await page.mouse.up();
      expect(await felt(page)).toEqual(["lift", "align"]);
    });

    test("⌘B's fold and unfold of the sidebar are a step each", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}`);
      await forget(page);
      const rail = page.locator("#bots-rail");
      await page.keyboard.press("ControlOrMeta+b");
      await expect(rail).toHaveAttribute("data-width", "pictures");
      await page.keyboard.press("ControlOrMeta+b");
      await expect(rail).not.toHaveAttribute("data-width", "pictures");
      expect(await felt(page)).toEqual(["align", "align"]);
    });
  });
}

test.describe("trackpad feedback at each other moment", () => {
  test.use(contextFor(WIDE, "dark"));

  test("the sidebar's edge dragged across into or out of its pictures is a step, and Escape back across is one more", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const edge = page.getByRole("separator", { name: "Sidebar width" });
    const rail = page.locator("#bots-rail");
    const box = (await edge.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await forget(page);
    // An ordinary width change: nothing.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y, { steps: 6 });
    await page.mouse.up();
    expect(await felt(page)).toEqual([]);
    // Into the pictures and out again in one drag, then Escape where it began: two steps only.
    const at = (await edge.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(30, y, { steps: 8 });
    await expect(rail).toHaveAttribute("data-width", "pictures");
    await page.mouse.move(at.x + at.width / 2, y, { steps: 8 });
    await expect(rail).not.toHaveAttribute("data-width", "pictures");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await felt(page)).toEqual(["align", "align"]);
    // Into the pictures, then Escape: put back across the line, a step each way.
    await forget(page);
    await page.mouse.move(at.x + at.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(30, y, { steps: 8 });
    await expect(rail).toHaveAttribute("data-width", "pictures");
    await page.keyboard.press("Escape");
    await expect(rail).not.toHaveAttribute("data-width", "pictures");
    await page.mouse.up();
    expect(await felt(page)).toEqual(["align", "align"]);
  });

  test("Appearance: each mode pressed, a card or its side applied, a theme saved or imported, and a delete undone", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await forget(page);
    // System, Light and Dark, each pressed, the one in use too.
    const modes = page.getByRole("radiogroup", { name: "Appearance" });
    for (const mode of ["System", "Light", "Dark", "Dark"])
      await modes.getByRole("radio", { name: mode }).click();
    // Other choices on the page are not these moments.
    await settings
      .getByRole("radiogroup", { name: "Your messages" })
      .getByRole("radio", { name: "Neutral" })
      .click();
    expect(await felt(page)).toEqual(["align", "align", "align", "align"]);

    // A card applied, and one of its sides; the System menu's own choice is not.
    await forget(page);
    const ocean = settings.getByRole("listitem").filter({ hasText: /^Ocean$/ });
    await ocean.getByRole("button", { name: "Use Ocean", exact: true }).click();
    await ocean.getByRole("button", { name: "Options for Ocean" }).click();
    await page.getByRole("menuitem", { name: "Use in light mode" }).click();
    await modes.getByRole("radio", { name: "System" }).click();
    await ocean.getByRole("button", { name: "Options for Ocean" }).click();
    await page.getByRole("menuitemradio", { name: "Use for dark mode" }).click();
    expect(await felt(page)).toEqual(["align", "align", "align"]);

    // A custom theme saved, a file imported, and a refused import.
    await forget(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    let dialog = page.getByRole("dialog", { name: "Add theme" });
    await dialog.getByRole("textbox", { name: "Theme name" }).fill("Harbour");
    await dialog.getByRole("button", { name: "Save theme" }).click();
    await expect(dialog).toHaveCount(0);
    await settings.getByRole("button", { name: "Import theme" }).click();
    dialog = page.getByRole("dialog", { name: "Import theme" });
    const file = dialog.getByRole("textbox", { name: "Theme JSON" });
    await file.fill(JSON.stringify({ version: 1, name: "Reef", colors: { accent: "url(x)" } }));
    await dialog.getByRole("button", { name: "Import and apply" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(await felt(page)).toEqual(["confirm"]);
    await file.fill(
      JSON.stringify({
        version: 1,
        name: "Reef",
        appearance: "dark",
        colors: { accent: "#e0b040" },
      }),
    );
    await dialog.getByRole("button", { name: "Import and apply" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await felt(page)).toEqual(["confirm", "confirm"]);

    // A saved theme deleted, then put back by Undo.
    await forget(page);
    const harbour = settings.getByRole("listitem").filter({ hasText: "Harbour" });
    await harbour.getByRole("button", { name: "Options for Harbour" }).click();
    await page.getByRole("menuitem", { name: "Delete theme" }).click();
    await expect(harbour).toHaveCount(0);
    await settings.getByRole("status").getByRole("button", { name: "Undo" }).click();
    await expect(harbour).toHaveCount(1);
    expect(await felt(page)).toEqual(["return"]);
  });

  test("Studio: a theme made and confirmed, New and Refine, one refined in place, Surprise me, and Undo", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
    const card = page.getByRole("region", { name: "Studio", exact: true });
    const box = card.getByRole("textbox", { name: "Describe a theme" });
    const answer = (value: unknown) =>
      page.evaluate(
        (given) =>
          (
            window as unknown as { clawtrateDesigner: { answer(value: unknown): void } }
          ).clawtrateDesigner.answer(given),
        value,
      );
    const theme = (
      name: string,
      fields: typeof fullDesign | typeof interfaceDesign = fullDesign,
    ) => ({
      ...fields,
      name,
      light: {
        background: "#f7f3ea",
        sidebar: "#ece4d3",
        accent: "#9a6b12",
        messages: "#e8dcc0",
        text: "#1d2433",
        secondary: "#53689c",
      },
      dark: {
        background: "#101828",
        sidebar: "#0b1220",
        accent: "#d4a84b",
        messages: "#26334d",
        text: "#f2ede1",
        secondary: "#7d93c7",
      },
    });
    await forget(page);
    await box.fill("midnight blue with soft gold accents");
    await box.press("Enter");
    await answer(theme("Midnight Gold"));
    await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
    expect(await felt(page)).toEqual(["confirm"]);

    // Its prompt reused in a New draft: a step, and nothing sent.
    await forget(page);
    const log = card.getByRole("log", { name: "Theme conversation" });
    await log.getByTitle("Inspect the generated palette").click();
    await log.getByRole("button", { name: "Reuse prompt" }).click();
    await expect(box).toHaveValue("midnight blue with soft gold accents");
    expect(await felt(page)).toEqual(["align"]);

    // New and Refine; then a refinement of the theme it made, changed in place: no confirm.
    await forget(page);
    await card.getByRole("button", { name: "New", exact: true }).click();
    await card.getByRole("button", { name: "Refine", exact: true }).click();
    await box.fill("a warmer sidebar");
    await box.press("Enter");
    await answer(theme("Midnight Gold", interfaceDesign));
    await expect(card.getByText("Updated and saved Midnight Gold.")).toBeVisible();
    expect(await felt(page)).toEqual(["align", "align"]);

    // Surprise me: a step as it starts a new theme, and a confirm when it lands.
    await forget(page);
    await card.getByRole("button", { name: "Surprise me" }).click();
    await answer(theme("Harbour Lights"));
    await expect(card.getByText("Created and saved Harbour Lights.")).toBeVisible();
    expect(await felt(page)).toEqual(["align", "confirm"]);

    // Undo puts each back.
    await forget(page);
    await card.getByRole("button", { name: "Undo" }).click();
    await expect(card.getByText("Created and saved Harbour Lights.")).toHaveCount(0);
    expect(await felt(page)).toEqual(["return"]);
  });

  test("Routines: a pause and a resume, the calendar's Previous, Next and a date, the days of a week, a save and a delete", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&routines=on&access=admin");
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const view = page.getByTestId("routines-view");
    const row = (name: string) => view.getByTestId("routine-row").filter({ hasText: name });
    await forget(page);
    const toggle = row("Morning digest").getByRole("switch");
    await toggle.click();
    await expect(page.getByTestId("b-announcer")).toHaveText("Paused “Morning digest” for Marlow");
    await toggle.click();
    await expect(page.getByTestId("b-announcer")).toHaveText("Resumed “Morning digest” for Marlow");
    expect(await felt(page)).toEqual(["align", "align"]);

    // The calendar: Next and Previous step; Today and a span do not; a date in the strip steps.
    await forget(page);
    await view.getByRole("button", { name: "Calendar", exact: true }).click();
    await view.getByRole("radio", { name: "Week" }).click();
    await page.getByRole("button", { name: "Next 7 days" }).click();
    await page.getByRole("button", { name: "Previous 7 days" }).click();
    await page.getByRole("button", { name: "Today" }).click();
    await view.locator(".r-week button").nth(2).click();
    await expect(view.getByRole("radio", { name: "Day", exact: true })).toBeChecked();
    expect(await felt(page)).toEqual(["align", "align", "align"]);

    // The editor: each day of the week pressed steps; Save confirms.
    await view.getByRole("button", { name: "Schedule", exact: true }).click();
    await row("Morning digest").locator(".r-row-main").click();
    const editor = page.getByTestId("routine-editor");
    await pickFrom(editor.getByLabel("Repeats"), "Choose days");
    await forget(page);
    const days = editor.getByRole("group", { name: "Days of the week" });
    await days.getByRole("button", { name: "Saturday" }).click();
    await days.getByRole("button", { name: "Saturday" }).click();
    await days.getByRole("button", { name: "Sunday" }).click();
    expect(await felt(page)).toEqual(["align", "align", "align"]);
    await editor.getByRole("button", { name: /^(Save changes|Create routine)$/ }).click();
    await expect(editor).toHaveCount(0);
    expect(await felt(page)).toEqual(["align", "align", "align", "confirm"]);

    // Deleted from its page: a confirm once the delete is done.
    await forget(page);
    await row("Plan the week").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await view.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await page
      .getByTestId("routine-delete")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(page.getByTestId("b-announcer")).toHaveText("Deleted Plan the week for Pip");
    expect(await felt(page)).toEqual(["confirm"]);
  });

  test("Routines: Undo of a pause, a resume and a delete is a return once it is put back; one that couldn't is nothing", async ({
    page,
  }) => {
    const open = async (query: string) => {
      await openFixture(page, `scene=main&routines=on&access=admin&delete=keep${query}`);
      await onEngine(page);
      await page.getByRole("button", { name: "Routines", exact: true }).click();
    };
    await open("");
    const view = page.getByTestId("routines-view");
    const notice = view.getByTestId("rail-notice");
    const row = (name: string) => view.getByTestId("routine-row").filter({ hasText: name });
    const announcer = page.getByTestId("b-announcer");
    await forget(page);
    await row("Morning digest").getByRole("switch").click();
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(announcer).toHaveText("Put back “Morning digest” for Marlow");
    expect(await felt(page)).toEqual(["align", "return"]);

    // Deleted at once, then put back by Undo: one return, after the delete's confirm.
    await forget(page);
    await row("Plan the week").locator(".r-row-main").click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
    await expect(notice).toContainText("Deleted “Plan the week” for Pip");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(announcer).toHaveText("Put back “Plan the week” for Pip");
    expect(await felt(page)).toEqual(["confirm", "return"]);

    // An Undo that couldn't put it back is nothing on the trackpad.
    await open("&restore=gone");
    await forget(page);
    await row("Plan the week").locator(".r-row-main").click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(notice).toHaveText(
      /Couldn't put back “Plan the week” for Pip: it's gone for good\./,
    );
    expect(await felt(page)).toEqual(["confirm"]);
  });

  test("a task settled is a confirm and put back by Undo a return; a settle refused is nothing", async ({
    page,
  }) => {
    type Fixture = { refuse(type: string): void };
    await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
    await page.locator(".show-all").click();
    const tasks = page.getByRole("list", { name: "Otto's tasks" });
    await forget(page);
    await tasks.getByRole("button", { name: /^Settle Certificate renewal/ }).click();
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText("Certificate renewal");
    expect(await felt(page)).toEqual(["confirm"]);
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(tasks.getByRole("button", { name: /^Settle Certificate renewal/ })).toHaveCount(1);
    expect(await felt(page)).toEqual(["confirm", "return"]);

    await forget(page);
    await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.refuse("archiveTask"),
    );
    await tasks.getByRole("button", { name: /^Settle Certificate renewal/ }).click();
    await expect(notice).toContainText("Couldn't settle Certificate renewal");
    expect(await felt(page)).toEqual([]);
  });

  test("Studio pictures: each batch taken in steps, one of several removed steps, the last removed is nothing, and a local wallpaper confirms", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`);
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
    const card = page.getByRole("region", { name: "Studio", exact: true });
    const references = card.getByRole("img", { name: /reference/i });
    const attach = async () => {
      const chooser = page.waitForEvent("filechooser");
      await card.getByRole("button", { name: /Attach image|Add another image/ }).click();
      await (await chooser).setFiles("assets/brand/logo.png");
    };
    await forget(page);
    await attach();
    await expect(references).toHaveCount(1);
    await attach();
    await expect(references).toHaveCount(2);
    expect(await felt(page)).toEqual(["align", "align"]);
    await card.getByRole("button", { name: "Remove image 2" }).click();
    await expect(references).toHaveCount(1);
    expect(await felt(page)).toEqual(["align", "align", "align"]);
    await card.getByRole("button", { name: "Remove image" }).click();
    await expect(references).toHaveCount(0);
    expect(await felt(page)).toEqual(["align", "align", "align"]);

    await forget(page);
    await attach();
    await expect(references).toHaveCount(1);
    await card.getByRole("button", { name: "Set wallpaper locally" }).click();
    await expect(
      card.getByText("Saved My wallpaper on this device. No image was sent."),
    ).toBeVisible();
    expect(await felt(page)).toEqual(["align", "confirm"]);
  });
});
