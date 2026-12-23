// Importing a VS Code color theme from this computer (#3454): a file dropped on Import theme's
// chooser, or chosen, opens in the theme panel on the app itself, each side on its own, the side
// made from the other saying so, with code to judge it by; two files are paired by their sides, and
// a file that names none is asked about; a refused file says the reader's sentence; Install saves
// one theme, applies it and offers Undo. Every file here is synthetic. The page clock is installed
// and paused before each navigation; every check waits for a state, never for time.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, NOW, OTTO_DISK, settingsPage, SIZES, type Size } from "./fixture.ts";

const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;
const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

type Mode = "dark" | "light";
type FileText = { name: string; text: string };

/** A small made-up VS Code color theme. */
function vscodeFile(name: string, type: string | undefined, dark: boolean): string {
  return JSON.stringify(
    {
      name,
      ...(type ? { type } : {}),
      colors: dark
        ? {
            "editor.background": "#14181f",
            "editor.foreground": "#d8dee9",
            "sideBar.background": "#10141a",
            "textLink.foreground": "#6cb6ff",
            "button.background": "#3a6ea5",
            "editorWarning.foreground": "#e5c07b",
            "editorError.foreground": "#ef7a7a",
          }
        : {
            "editor.background": "#f7f5ef",
            "editor.foreground": "#2b2f36",
            "sideBar.background": "#efece4",
            "textLink.foreground": "#1d5fa8",
            "button.background": "#2f6db0",
            "editorWarning.foreground": "#8f5a00",
            "editorError.foreground": "#b3261e",
          },
      tokenColors: [
        { scope: "comment", settings: { foreground: dark ? "#7f8c98" : "#5f6670" } },
        { scope: "keyword", settings: { foreground: dark ? "#ff9ac1" : "#a3195b" } },
        { scope: "string", settings: { foreground: dark ? "#a5e07a" : "#256b29" } },
        { scope: "constant.numeric", settings: { foreground: dark ? "#f4b860" : "#8f4700" } },
        { scope: "entity.name", settings: { foreground: dark ? "#7cc7ff" : "#1d5fa8" } },
      ],
    },
    null,
    2,
  );
}

export const FILES = {
  dark: { name: "harbour-dark.json", text: vscodeFile("Harbour Dark", "dark", true) },
  light: { name: "harbour-light.json", text: vscodeFile("Harbour Light", "light", false) },
  hc: { name: "harbour-hc.json", text: vscodeFile("Harbour High Contrast", "hc-black", true) },
  unsided: { name: "harbour.json", text: vscodeFile("Harbour", undefined, true) },
} satisfies Record<string, FileText>;

/** A Clawtrate theme file, which never pairs with another. */
const CLAWTRATE: FileText = {
  name: "tide.json",
  text: JSON.stringify({
    version: 1,
    name: "Tide",
    appearance: "dark",
    colors: { background: "#0e1a26" },
  }),
};

/** Each refusal, the file that causes it and the sentence when chosen with another file. */
export const REFUSED: Array<[string, FileText, string]> = [
  [
    "That isn't a VS Code color theme file.",
    { name: "bad.json", text: '{"colors": {"editor.background": "red"}}' },
    "bad.json isn't a VS Code color theme file.",
  ],
  [
    "This theme file is too large or too complex to read.",
    { name: "deep.json", text: `{"x": ${"[".repeat(20)}${"]".repeat(20)}}` },
    "deep.json is too large or too complex to read.",
  ],
  [
    "This theme file gives the same setting two different values.",
    {
      name: "twice.json",
      text: '{"colors": {"editor.background": "#101010", "editor.background": "#202020"}}',
    },
    "twice.json gives the same setting two different values.",
  ],
  [
    "This theme file has no colors Clawtrate can use.",
    {
      name: "empty.json",
      text: '{"name": "Empty", "colors": {"editorCursor.foreground": "#fff"}}',
    },
    "empty.json has no colors Clawtrate can use.",
  ],
];

/** The page with its clock installed and paused first, then the fixture loaded. */
export async function start(page: Page, mode: Mode, more = "") {
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto(`/?${SCENE}${more}&theme=${mode}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

/** Settings › Appearance, open. */
export async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  return settings;
}

/** Import theme's dialog, open. */
export async function importDialog(page: Page) {
  const settings = await appearance(page);
  await settings.getByRole("button", { name: "Import theme" }).click();
  // The panel's title is Import theme too: the dialog is found by its own id.
  const dialog = page.getByTestId("theme-dialog");
  await expect(dialog.getByTestId("theme-drop")).toBeVisible();
  return dialog;
}

/** Files carried over the drop target; dropped unless `hold`. */
export async function drop(target: Locator, files: FileText[], hold = false) {
  const transfer = await target.page().evaluateHandle((list) => {
    const data = new DataTransfer();
    for (const each of list)
      data.items.add(new File([each.text], each.name, { type: "application/json" }));
    return data;
  }, files);
  await target.dispatchEvent("dragenter", { dataTransfer: transfer });
  await target.dispatchEvent("dragover", { dataTransfer: transfer });
  if (!hold) await target.dispatchEvent("drop", { dataTransfer: transfer });
}

export const choose = (dialog: Locator, files: FileText[]) =>
  dialog.locator('input[type="file"]').setInputFiles(
    files.map((each) => ({
      name: each.name,
      mimeType: "application/json",
      buffer: Buffer.from(each.text),
    })),
  );

const panel = (page: Page) => page.getByTestId("theme-panel");
const root = (page: Page, key: "palette" | "theme") =>
  page.evaluate((name) => document.documentElement.dataset[name], key);

/** The panel open on an import, settled: its title, the theme and side it shows. */
async function importing(page: Page, who: string) {
  await expect(panel(page).getByRole("heading", { name: "Import theme" })).toBeVisible();
  await expect(panel(page).locator(".tp-title p")).toHaveText(who);
  await expect.poll(() => root(page, "palette")).toBe("preview");
}

const sideButton = (page: Page, side: "Light" | "Dark") =>
  panel(page)
    .getByRole("group", { name: "Appearance to edit" })
    .getByRole("button", { name: side });

for (const [size, mode] of [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
] as Array<[Size, Mode]>) {
  test.describe(`theme import ${size.name} ${mode}`, () => {
    test.use(contextFor(size, mode));

    test("#3497: a dropped file opens in the panel, each side on its own, the made side saying so", async ({
      page,
    }) => {
      await start(page, mode);
      const dialog = await importDialog(page);
      const target = dialog.getByTestId("theme-drop");
      await expect(target).toHaveText("Choose or drop a theme file");
      await drop(target, [FILES.dark], true);
      await expect(target).toHaveAttribute("data-over", "true");
      await expect(target).toHaveText("Drop to import");
      await drop(target, [FILES.dark]);
      await expect(dialog).toHaveCount(0);
      await importing(page, "Harbour Dark · Dark");
      expect(await root(page, "theme")).toBe("dark");
      await expect(panel(page).locator(".tp-made")).toHaveCount(0);
      await expect(
        panel(page).getByTestId("reply-code").locator(".hljs-keyword").first(),
      ).toHaveText("export");
      // The file's code colors are its side's Code rows, painted on the sample.
      await panel(page).getByRole("radio", { name: "Advanced" }).click();
      const keywords = panel(page).locator('[data-color="--code-keyword"]');
      await expect(keywords.locator("p").first()).toHaveText("Set by this theme");
      const keyword = panel(page).getByTestId("reply-code").locator(".hljs-keyword").first();
      const painted = await page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--code-keyword"),
      );
      expect(painted).toMatch(/^#[0-9a-f]{6}$/);
      const rgb = `rgb(${[1, 3, 5].map((at) => Number.parseInt(painted.slice(at, at + 2), 16)).join(", ")})`;
      await expect(keyword).toHaveCSS("color", rgb);
      await sideButton(page, "Light").click();
      await expect(panel(page).locator(".tp-title p")).toHaveText("Harbour Dark · Light");
      await expect(panel(page).locator(".tp-made")).toHaveText("Made from the dark version.");
      expect(await root(page, "theme")).toBe("light");
      // The made side has no code colors of its own: its Code rows borrow.
      await expect(keywords.locator("p").first()).toHaveText("From Accent");
      expect(
        await page.evaluate(() =>
          document.documentElement.style.getPropertyValue("--code-keyword"),
        ),
      ).toBe("");
      // The System setting is left as it was: only the preview shows a side.
      expect(await page.evaluate(() => localStorage.getItem("clawtrate.mode"))).toBeNull();
    });

    test("#3497: a file that names no side is set by its background, and can be changed", async ({
      page,
    }) => {
      await start(page, mode);
      let dialog = await importDialog(page);
      // Its background is dark: the dark side is chosen, said, and Preview is ready.
      await choose(dialog, [FILES.unsided]);
      await expect(dialog.getByRole("status")).toHaveText(
        "harbour.json doesn't say whether it's light or dark, so it's set by its background.",
      );
      const file = dialog.getByRole("list", { name: "File to import" });
      await expect(file.getByRole("radio", { name: "Dark" })).toBeChecked();
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeEnabled();
      await file.getByRole("radio", { name: "Light" }).click();
      await file.getByRole("radio", { name: "Light" }).press("ArrowLeft");
      await expect(file.getByRole("radio", { name: "Dark" })).toBeChecked();
      await file.getByRole("radio", { name: "Dark" }).press("ArrowRight");
      await expect(file.getByRole("radio", { name: "Light" })).toBeChecked();
      await dialog.getByRole("button", { name: "Preview" }).click();
      await importing(page, "Harbour · Light");
      await expect(panel(page).locator(".tp-made")).toHaveCount(0);
      await sideButton(page, "Dark").click();
      await expect(panel(page).locator(".tp-made")).toHaveText("Made from the light version.");
      await panel(page).getByRole("button", { name: "Cancel" }).click();
      // High contrast names its side: straight to the preview.
      dialog = await importDialog(page);
      await choose(dialog, [FILES.hc]);
      await importing(page, "Harbour High Contrast · Dark");
    });

    test("#3507: two files pair at their sides, ask when they collide, and preview dark first", async ({
      page,
    }) => {
      await start(page, mode);
      let dialog = await importDialog(page);
      await expect(dialog.locator('input[type="file"]')).toHaveAttribute("multiple");
      // Listed in the order they came, each at the side it states, with Preview ready.
      await choose(dialog, [FILES.light, FILES.dark]);
      const files = dialog.getByRole("list", { name: "Files to import" });
      await expect(files.getByRole("listitem")).toHaveCount(2);
      await expect(files.getByRole("listitem").first()).toContainText(FILES.light.name);
      const sideOf = (file: string) => files.getByRole("radiogroup", { name: `${file} is` });
      await expect(sideOf(FILES.light.name).getByRole("radio", { name: "Light" })).toBeChecked();
      await expect(sideOf(FILES.dark.name).getByRole("radio", { name: "Dark" })).toBeChecked();
      const go = dialog.getByRole("button", { name: "Preview" });
      await expect(go).toBeEnabled();
      await expect(dialog.getByRole("status")).toHaveCount(0);
      // Two at one side ask, and Preview waits.
      await sideOf(FILES.light.name).getByRole("radio", { name: "Dark" }).click();
      await expect(dialog.getByRole("status")).toHaveText(
        "Both files are dark. Choose one for each side.",
      );
      await expect(go).toBeDisabled();
      await sideOf(FILES.light.name).getByRole("radio", { name: "Light" }).click();
      await expect(dialog.getByRole("status")).toHaveCount(0);
      await go.click();
      // One name for both, the first listed file's without its closing "Light"; dark shown first.
      await importing(page, "Harbour · Dark");
      await expect(panel(page).locator(".tp-made")).toHaveCount(0);
      await sideButton(page, "Light").click();
      await expect(panel(page).locator(".tp-made")).toHaveCount(0);
      await panel(page).getByRole("button", { name: "Cancel" }).click();
      // More than two, or a Clawtrate theme file with another, are refused in one sentence.
      dialog = await importDialog(page);
      await drop(dialog.getByTestId("theme-drop"), [FILES.dark, FILES.light, FILES.hc]);
      await expect(dialog.getByRole("alert")).toHaveText(
        "Choose one theme file, or the light and dark files of one theme.",
      );
      await choose(dialog, [CLAWTRATE, FILES.dark]);
      await expect(dialog.getByRole("alert")).toHaveText(
        "Choose one theme file, or the light and dark files of one theme.",
      );
      await expect(panel(page)).toHaveCount(0);
      // A file with no side of its own takes its background's, said, and can collide too.
      await choose(dialog, [FILES.unsided, FILES.dark]);
      await expect(dialog.getByRole("status")).toHaveText(
        "harbour.json doesn't say whether it's light or dark, so it's set by its background." +
          "Both files are dark. Choose one for each side.",
      );
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeDisabled();
    });

    test("#3497: Install saves one theme with both sides, applies it, and Undo takes it back", async ({
      page,
    }) => {
      await start(page, mode);
      const dialog = await importDialog(page);
      await choose(dialog, [FILES.dark]);
      await importing(page, "Harbour Dark · Dark");
      await panel(page).getByRole("button", { name: "Import and apply" }).click();
      await expect(panel(page)).toHaveCount(0);
      const settings = settingsPage(page);
      const notice = settings.locator(".ap-notice").filter({ hasText: "Imported Harbour Dark." });
      await expect(notice).toBeVisible();
      const installed = await root(page, "palette");
      expect(installed).toMatch(/^custom-[0-9a-f]{16}$/);
      const saved = () =>
        page.evaluate(() =>
          (
            JSON.parse(localStorage.getItem("clawtrate.saved-themes") ?? "[]") as { name: string }[]
          ).map((theme) => theme.name),
        );
      expect(await saved()).toEqual(["Harbour Dark"]);
      expect(
        await page.evaluate(() => JSON.parse(localStorage.getItem("clawtrate.themes") ?? "{}")),
      ).toEqual({ light: installed, dark: installed });
      await notice.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => root(page, "palette")).toBe("clawtrate");
      expect(await saved()).toEqual([]);
      // Installed twice, the second never takes the first one's name.
      for (let round = 0; round < 2; round++) {
        await choose(await importDialog(page), [FILES.dark]);
        await importing(page, "Harbour Dark · Dark");
        await panel(page).getByRole("button", { name: "Import and apply" }).click();
        await expect(panel(page)).toHaveCount(0);
      }
      expect(await saved()).toEqual(["Harbour Dark 2", "Harbour Dark"]);
      // An install writes nothing about Extended.
      expect(await page.evaluate(() => localStorage.getItem("clawtrate.extended"))).toBeNull();
      // Undo is offered until anything follows: another theme picked takes it away.
      const last = settings.locator(".ap-notice").filter({ hasText: "Imported Harbour Dark 2." });
      await expect(last.getByRole("button", { name: "Undo" })).toBeVisible();
      await settings.getByRole("button", { name: "Use Sundown" }).click();
      await expect.poll(() => root(page, "palette")).toBe("sundown");
      await expect(last.getByRole("button", { name: "Undo" })).toHaveCount(0);
      expect(await saved()).toEqual(["Harbour Dark 2", "Harbour Dark"]);
    });

    if (size !== WIDE || mode !== "dark") return;

    test("#3497: pasted themes give the same refusal as chosen files", async ({ page }) => {
      await start(page, mode);
      const dialog = await importDialog(page);
      for (const [line, file] of REFUSED) {
        await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(file.text);
        await dialog.getByRole("button", { name: /^(Preview|Import and apply)$/ }).click();
        await expect(dialog.getByRole("alert")).toHaveText(line);
        await expect(panel(page)).toHaveCount(0);
      }
    });

    test("#3497: each refusal says the reader's sentence, and the file is not read any other way", async ({
      page,
    }) => {
      await start(page, mode);
      const dialog = await importDialog(page);
      for (const [line, file] of REFUSED) {
        await choose(dialog, [file]);
        await expect(dialog.getByRole("alert")).toHaveText(line);
        await expect(panel(page)).toHaveCount(0);
      }
      // A file of neither kind says so, chosen or pasted, and the button stays Import and apply.
      await choose(dialog, [{ name: "list.json", text: "[1, 2, 3]" }]);
      await expect(dialog.getByRole("alert")).toHaveText(
        "That isn't a Clawtrate or VS Code theme file.",
      );
      await dialog.getByRole("textbox", { name: "Theme JSON" }).fill('{"name": "notes"}');
      await expect(dialog.getByRole("button", { name: "Import and apply" })).toBeVisible();
      await dialog.getByRole("button", { name: "Import and apply" }).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "That isn't a Clawtrate or VS Code theme file.",
      );
      await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(FILES.dark.text);
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeVisible();
      await dialog.getByRole("textbox", { name: "Theme JSON" }).fill("");
      // A Clawtrate theme file still goes the way it always has.
      await choose(dialog, [
        {
          name: "tide.json",
          text: JSON.stringify({
            version: 1,
            name: "Tide",
            appearance: "dark",
            colors: { background: "#0e1a26" },
          }),
        },
      ]);
      await expect(dialog.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(/"Tide"/);
      await expect(dialog.getByRole("alert")).toHaveCount(0);
    });

    test("#3516: Import theme names the first refused file only when given two", async ({
      page,
    }) => {
      await start(page, mode);
      const dialog = await importDialog(page);
      const alert = dialog.getByRole("alert");
      for (const [line, file, named] of REFUSED) {
        await choose(dialog, [FILES.dark, file]);
        await expect(alert).toHaveText(named);
        await choose(dialog, [file]);
        await expect(alert).toHaveText(line);
      }
      const [, first, named] = REFUSED[0]!;
      const [, second] = REFUSED[1]!;
      await drop(dialog.getByTestId("theme-drop"), [first, second]);
      await expect(alert).toHaveText(named);
    });

    test("#3507: among two files, one of neither kind is named; two of one name each get their line", async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await start(page, mode);
      const dialog = await importDialog(page);
      const notes = { name: "notes.json", text: '{"name": "notes"}' };
      await choose(dialog, [FILES.dark, notes]);
      await expect(dialog.getByRole("alert")).toHaveText(
        "notes.json isn't a Clawtrate or VS Code theme file.",
      );
      // One file, and pasted text, say it as the reader does.
      await choose(dialog, [notes]);
      await expect(dialog.getByRole("alert")).toHaveText(
        "That isn't a Clawtrate or VS Code theme file.",
      );
      await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(notes.text);
      await dialog.getByRole("button", { name: "Import and apply" }).click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "That isn't a Clawtrate or VS Code theme file.",
      );
      await dialog.getByRole("textbox", { name: "Theme JSON" }).fill("");
      // Two dropped files of one name, neither stating a side: both listed, a line each.
      await drop(dialog.getByTestId("theme-drop"), [FILES.unsided, FILES.unsided]);
      const files = dialog.getByRole("list", { name: "Files to import" });
      await expect(files.getByRole("listitem")).toHaveCount(2);
      const line =
        "harbour.json doesn't say whether it's light or dark, so it's set by its background.";
      await expect(dialog.getByRole("status").locator("p")).toHaveText([
        line,
        line,
        "Both files are dark. Choose one for each side.",
      ]);
      // Their side choices are named by place, and each changes only its own file's side.
      const first = files.getByRole("radiogroup", { name: "First file, harbour.json, is" });
      const second = files.getByRole("radiogroup", { name: "Second file, harbour.json, is" });
      await expect(first.getByRole("radio", { name: "Dark" })).toBeChecked();
      await expect(second.getByRole("radio", { name: "Dark" })).toBeChecked();
      await first.getByRole("radio", { name: "Light" }).click();
      await expect(first.getByRole("radio", { name: "Light" })).toBeChecked();
      await expect(second.getByRole("radio", { name: "Dark" })).toBeChecked();
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeEnabled();
      await second.getByRole("radio", { name: "Light" }).click();
      await expect(second.getByRole("radio", { name: "Light" })).toBeChecked();
      await expect(first.getByRole("radio", { name: "Light" })).toBeChecked();
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeDisabled();
      expect(errors).toEqual([]);
    });

    test("#3507: two files pair by keyboard alone, from the chooser to the preview", async ({
      page,
    }) => {
      await start(page, mode);
      const dialog = await importDialog(page);
      const day = { name: "day.json", text: FILES.light.text.replace("Harbour Light", "Day") };
      const night = { name: "night.json", text: FILES.dark.text.replace("Harbour Dark", "Night") };
      await choose(dialog, [day, night]);
      const files = dialog.getByRole("list", { name: "Files to import" });
      const radio = (file: string, side: "Light" | "Dark") =>
        files.getByRole("radiogroup", { name: `${file} is` }).getByRole("radio", { name: side });
      /** Tab forward until `target` has the keyboard. */
      const tabTo = async (target: Locator) => {
        for (let step = 0; step < 12; step += 1) {
          if (await target.evaluate((element) => element === document.activeElement)) return;
          await page.keyboard.press("Tab");
        }
        await expect(target).toBeFocused();
      };
      // Into the first file's side, which is Light: the arrow moves it to Dark, two at one side.
      await tabTo(radio(day.name, "Light"));
      await page.keyboard.press("ArrowRight");
      await expect(radio(day.name, "Dark")).toBeChecked();
      await expect(radio(day.name, "Dark")).toBeFocused();
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeDisabled();
      // On to the second file's: Dark, moved to Light, and the two are apart again.
      await tabTo(radio(night.name, "Dark"));
      await page.keyboard.press("ArrowLeft");
      await expect(radio(night.name, "Light")).toBeChecked();
      await expect(dialog.getByRole("status")).toHaveCount(0);
      // On to Preview, and Enter.
      await tabTo(dialog.getByRole("button", { name: "Preview" }));
      await page.keyboard.press("Enter");
      // The first listed file names the pair; dark is shown first, which is now day.json's.
      await importing(page, "Day · Dark");
    });

    test("#3497: the command palette's theme choice during an import is held", async ({ page }) => {
      await start(page, mode, "&engine=on&search=on");
      await choose(await importDialog(page), [FILES.dark]);
      await importing(page, "Harbour Dark · Dark");
      await page.keyboard.press("ControlOrMeta+Shift+y");
      await page.getByRole("option", { name: "Ocean", exact: true }).click();
      await expect(
        panel(page)
          .getByRole("status")
          .filter({ hasText: /^Finish editing/ }),
      ).toHaveText("Finish editing Harbour Dark first.");
      await importing(page, "Harbour Dark · Dark");
    });

    test("#3497: with a changed edit open, Import theme says to finish it first", async ({
      page,
    }) => {
      await start(page, mode);
      const settings = await appearance(page);
      await settings.getByRole("button", { name: "Add theme" }).click();
      await panel(page).getByLabel("Background color").fill("#203040");
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(page.getByTestId("theme-panel-pill")).toBeFocused();
      await settings.getByRole("button", { name: "Import theme" }).click();
      await expect(panel(page)).not.toHaveAttribute("data-minimized");
      await expect(panel(page).getByRole("status")).toHaveText(
        "Finish editing your new theme first.",
      );
      await expect(page.getByTestId("theme-dialog")).toHaveCount(0);
    });

    test("#3497: Escape leaves Inspect and never the import; × puts back what was saved", async ({
      page,
    }) => {
      await start(page, mode);
      await choose(await importDialog(page), [FILES.dark]);
      await importing(page, "Harbour Dark · Dark");
      const inspect = panel(page).getByRole("button", { name: "Inspect" });
      await inspect.click();
      await expect(inspect).toHaveAttribute("aria-pressed", "true");
      await page.keyboard.press("Escape");
      await expect(inspect).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.press("Escape");
      await importing(page, "Harbour Dark · Dark");
      // A change made in the preview comes back with Undo after the import is closed.
      await panel(page).getByLabel("Accent color", { exact: true }).fill("#e0a040");
      await panel(page).getByRole("button", { name: "Close" }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect.poll(() => root(page, "palette")).toBe("clawtrate");
      expect(await page.evaluate(() => localStorage.getItem("clawtrate.saved-themes"))).toBeNull();
      const notice = page
        .getByTestId("rail-notice")
        .filter({ hasText: "Harbour Dark wasn't imported." });
      await notice.getByRole("button", { name: "Undo" }).click();
      await importing(page, "Harbour Dark · Dark");
      await expect(panel(page).getByLabel("Accent color", { exact: true })).toHaveValue("#e0a040");
      await expect(panel(page).getByRole("button", { name: "Import and apply" })).toBeVisible();
    });

    test("#3497: no second choice while a file is read, and a read a close made stale never previews", async ({
      page,
    }) => {
      // Reading a file's text is held until the test lets it go, by file name.
      await page.addInitScript(() => {
        const held = new Map<string, () => void>();
        const read = File.prototype.text;
        let done = 0;
        Object.assign(window, {
          releaseRead: (name: string) => held.get(name)?.(),
          heldReads: () => [...held.keys()],
          readsDone: () => done,
        });
        File.prototype.text = function (this: File) {
          return new Promise<void>((go) => held.set(this.name, go))
            .then(() => read.call(this))
            .finally(() => void done++);
        };
      });
      await start(page, mode);
      const release = (name: string) =>
        page.evaluate(
          (file) => (window as unknown as { releaseRead(n: string): void }).releaseRead(file),
          name,
        );
      const held = () =>
        page.evaluate(() => (window as unknown as { heldReads(): string[] }).heldReads());
      // While a file is read the chooser takes no other: it is disabled, and a drop is ignored.
      let dialog = await importDialog(page);
      await drop(dialog.getByTestId("theme-drop"), [FILES.dark]);
      await expect.poll(held).toContain(FILES.dark.name);
      await expect(dialog.locator('input[type="file"]')).toBeDisabled();
      await drop(dialog.getByTestId("theme-drop"), [FILES.light]);
      expect(await held()).toEqual([FILES.dark.name]);
      await release(FILES.dark.name);
      await importing(page, "Harbour Dark · Dark");
      await panel(page).getByRole("button", { name: "Cancel" }).click();
      // A close before the read ends: nothing opens when it does.
      dialog = await importDialog(page);
      await choose(dialog, [FILES.light]);
      await expect.poll(held).toContain(FILES.light.name);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await release(FILES.light.name);
      const done = () =>
        page.evaluate(() => (window as unknown as { readsDone(): number }).readsDone());
      await expect.poll(done).toBe(2);
      await page.clock.runFor(100);
      await expect(panel(page)).toHaveCount(0);
      expect(await root(page, "palette")).toBe("clawtrate");
    });
  });
}

for (const rate of [6, 30]) {
  test.describe(`theme import at ${rate}x CPU throttle`, () => {
    test.use(contextFor(WIDE, "dark"));
    test.slow(rate === 30, "drawn at 30x CPU throttle");

    test("#3497: a drop to the preview, a side switch, Install and Undo hold their states", async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await start(page, "dark");
      const dialog = await importDialog(page);
      await drop(dialog.getByTestId("theme-drop"), [FILES.dark]);
      // A throttled file read can outlast a heading assertion. Wait for the
      // chooser to close before checking the new panel and its contents.
      await dialog.waitFor({ state: "detached" });
      await importing(page, "Harbour Dark · Dark");
      await sideButton(page, "Light").click();
      await expect(panel(page).locator(".tp-made")).toHaveText("Made from the dark version.");
      await panel(page).getByRole("button", { name: "Import and apply" }).click();
      await expect(panel(page)).toHaveCount(0);
      const notice = settingsPage(page)
        .locator(".ap-notice")
        .filter({ hasText: "Imported Harbour Dark." });
      await notice.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => root(page, "palette")).toBe("clawtrate");
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });

    test("#3497: a side set by its background goes to the preview, and Undo goes once another theme is picked", async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await start(page, "dark");
      const dialog = await importDialog(page);
      await choose(dialog, [FILES.unsided]);
      await expect(dialog.getByRole("status")).toHaveText(
        "harbour.json doesn't say whether it's light or dark, so it's set by its background.",
      );
      await dialog.getByRole("button", { name: "Preview" }).click();
      await importing(page, "Harbour · Dark");
      await panel(page).getByRole("button", { name: "Import and apply" }).click();
      await expect(panel(page)).toHaveCount(0);
      const settings = settingsPage(page);
      const notice = settings.locator(".ap-notice").filter({ hasText: "Imported Harbour." });
      await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
      await settings.getByRole("button", { name: "Use Sundown" }).click();
      await expect.poll(() => root(page, "palette")).toBe("sundown");
      await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });

    test("#3507: two files pair, a collision waits, and the pair previews dark first", async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await start(page, "dark");
      const dialog = await importDialog(page);
      await choose(dialog, [FILES.light, FILES.dark]);
      const files = dialog.getByRole("list", { name: "Files to import" });
      const light = files.getByRole("radiogroup", { name: `${FILES.light.name} is` });
      await light.getByRole("radio", { name: "Dark" }).click();
      await expect(dialog.getByRole("button", { name: "Preview" })).toBeDisabled();
      await light.getByRole("radio", { name: "Light" }).click();
      await dialog.getByRole("button", { name: "Preview" }).click();
      await importing(page, "Harbour · Dark");
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });
  });
}
