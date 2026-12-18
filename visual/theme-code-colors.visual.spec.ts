// A theme's own colors for code (#3454): a reply's code block and a file's code in the reader take
// the five colors the theme sets, and nothing else on the page changes; a theme that sets none
// paints code with the interface colors it borrows, as before. Advanced lists the five in a Code
// group, each row with its line. Structural checks only, each in a waited-for state.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { CODE_BORROWS } from "../packages/ui/src/appearance/paint-tokens.ts";
import { savedRecord } from "../packages/ui/src/appearance/theme-file.ts";
import { themeColors, type TokenName } from "../packages/ui/src/appearance/theme-overrides.ts";
import { THEMES, type Theme } from "../packages/ui/src/appearance/themes.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressFileRow,
  settle,
  SIZES,
  type Size,
} from "./fixture.ts";

const iris = THEMES.find((theme) => theme.id === "iris")!;
const ID = "custom-c0dec0dec0dec0de";
const CODE = Object.keys(CODE_BORROWS) as TokenName[];
/** Five colors far from Iris's own, for each side. */
const OWN: Record<"dark" | "light", Record<string, string>> = {
  dark: {
    "--code-comment": "#7f8c98",
    "--code-keyword": "#ff9ac1",
    "--code-string": "#a5e07a",
    "--code-literal": "#f4b860",
    "--code-name": "#7cc7ff",
  },
  light: {
    "--code-comment": "#5f6670",
    "--code-keyword": "#a3195b",
    "--code-string": "#256b29",
    "--code-literal": "#8f4700",
    "--code-name": "#1d5fa8",
  },
};
/** The highlighter's class for one of each group, in the order of `CODE`. */
const REPLY_CLASSES = ["hljs-comment", "hljs-keyword", "hljs-string", "hljs-number", "hljs-title"];
/** A JSON file shows names, strings and numbers. */
const READER_CLASSES: Record<string, string> = {
  "--code-name": "hljs-attr",
  "--code-string": "hljs-string",
  "--code-literal": "hljs-number",
};
const SAMPLE = [
  "Split the loop into legs of even effort:",
  "",
  "```ts",
  "// Three legs, about 100 m of climb each",
  "export function legs(stops: Stop[], parts = 3) {",
  '  return split(stops, "effort", parts * 100, true);',
  "}",
  "```",
].join("\n");

const theme = (own: boolean): Theme => ({
  ...iris,
  id: ID,
  name: "Harbour",
  saved: true,
  dark: own ? { ...iris.dark, tokens: OWN.dark } : iris.dark,
  light: own ? { ...iris.light, tokens: OWN.light } : iris.light,
});

async function seed(page: Page, own: boolean) {
  await page.addInitScript(
    ({ record, id }) => {
      localStorage.setItem("clawtrate.saved-themes", JSON.stringify([record]));
      localStorage.setItem("clawtrate.themes", JSON.stringify({ dark: id, light: id }));
    },
    { record: savedRecord(theme(own)), id: ID },
  );
}

/** The bot-pages scene with its Python answer swapped for a short sample with all five groups. */
async function openCode(page: Page, mode: "dark" | "light") {
  await openFixture(page, `scene=bot-pages&${OTTO_DISK}&panel=closed`, mode);
  await page.evaluate((sample) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(update: (s: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const transcripts = { ...state.transcripts };
      for (const [task, transcript] of Object.entries(transcripts)) {
        const items = transcript.items.map((item) => ({
          ...item,
          blocks: item.blocks?.map((block) =>
            block.kind === "text" && block.text.includes("```python")
              ? { ...block, text: sample }
              : block,
          ),
        }));
        transcripts[task] = { ...transcript, items } as typeof transcript;
      }
      return { ...state, transcripts };
    });
  }, SAMPLE);
  const block = page.getByTestId("reply-code").filter({ hasText: "Three legs" });
  await block.scrollIntoViewIfNeeded();
  await expect(block.locator(".hljs-keyword").first()).toHaveText("export");
  return block;
}

/** A painted color as rgb(), the way computed styles give it. */
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

/** What is painted on the page root, and each group's color in the reply and the reader. */
async function look(page: Page, mode: "dark" | "light") {
  const block = await openCode(page, mode);
  const colorOf = (where: typeof block, name: string) =>
    where
      .locator(`.${name}`)
      .first()
      .evaluate((element) => getComputedStyle(element).color);
  const reply = await Promise.all(REPLY_CLASSES.map((name) => colorOf(block, name)));
  const root = await page.evaluate(() => {
    const style = document.documentElement.style;
    return Object.fromEntries(
      Array.from({ length: style.length }, (_, at) => style.item(at))
        .filter((name) => name.startsWith("--"))
        .map((name) => [name, style.getPropertyValue(name)]),
    );
  });
  const borrowed = await page.evaluate(
    (names) =>
      names.map((name) => {
        const probe = document.createElement("span");
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    CODE.map((code) => CODE_BORROWS[code]!),
  );
  // The file's row sits under a page and a code card that take their size as they draw: both
  // drawn before the press, so the row is where it was pressed.
  const ridge = page.getByTestId("handed-page").first();
  await ridge.scrollIntoViewIfNeeded();
  await expect(ridge).toHaveAttribute("data-state", "drawn");
  await expect(page.getByTestId("handed-code").locator(".hljs-attr").first()).toBeVisible();
  const row = page.getByTestId("bot-file").filter({ hasText: "legs.json" });
  await pressFileRow(page, row);
  const reader = page.getByTestId("artifact-reader");
  await expect(reader.locator(".code-view[data-highlighted]")).toBeVisible();
  const file = Object.fromEntries(
    await Promise.all(
      Object.entries(READER_CLASSES).map(async ([code, name]) => [
        code,
        await colorOf(reader, name),
      ]),
    ),
  );
  return { reply, root, borrowed, file };
}

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const CASES: Array<[Size, "dark" | "light"]> = [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
];

for (const [size, mode] of CASES) {
  test.describe(`theme code colors ${size.name} ${mode}`, () => {
    test.use(contextFor(size, mode));

    test("#3454: code takes the theme's own colors, and nothing else on the page changes", async ({
      page,
      context,
    }) => {
      await seed(page, false);
      const plain = await look(page, mode);
      // No code colors: none painted, and each group draws in the color it borrows.
      for (const code of CODE) expect(plain.root).not.toHaveProperty(code);
      expect(plain.reply).toEqual(plain.borrowed);
      for (const [code, color] of Object.entries(plain.file))
        expect(color, code).toBe(plain.borrowed[CODE.indexOf(code as TokenName)]);

      const second = await context.newPage();
      await seed(second, true);
      const own = await look(second, mode);
      const expected = themeColors(theme(true)[mode], mode, "accent");
      // The same page, but for the five: every other color painted is as it was.
      const others = (root: Record<string, string>) =>
        Object.fromEntries(Object.entries(root).filter(([name]) => !name.startsWith("--code-")));
      expect(others(own.root)).toEqual(others(plain.root));
      expect(own.borrowed).toEqual(plain.borrowed);
      for (const code of CODE) expect(own.root[code], code).toBe(expected[code]);
      expect(own.reply).toEqual(CODE.map((code) => rgb(expected[code]!)));
      for (const [code, color] of Object.entries(own.file))
        expect(color, code).toBe(rgb(expected[code]!));
      await second.close();
    });
  });
}

const panel = (page: Page) => page.getByTestId("theme-panel");

test.describe("theme code colors in the editor", () => {
  test.use(contextFor(WIDE, "dark"));
  const SCENE = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;
  const NAMES = ["Comments", "Keywords", "Strings", "Numbers", "Names"];
  const BORROWED = ["Faint text", "Accent", "Needs you", "Error", "Text"];

  async function openEditor(page: Page, own: boolean) {
    await seed(page, own);
    await openFixture(page, SCENE);
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await expect(panel(page)).toBeVisible();
    return panel(page);
  }

  test("#3454: the Code group lists five rows, each naming the color it borrows", async ({
    page,
  }) => {
    const editor = await openEditor(page, false);
    await editor.getByRole("radio", { name: "Advanced" }).click();
    const group = editor
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: /^Code \d/ }) });
    await expect(group.getByRole("heading")).toHaveText("Code 5");
    for (const [at, code] of CODE.entries()) {
      const row = group.locator(`[data-color="${code}"]`);
      await expect(row.getByLabel(`${NAMES[at]} color`, { exact: true })).toBeVisible();
      await expect(row.locator("p").first()).toHaveText(`From ${BORROWED[at]}`);
      await expect(row.getByRole("button", { name: `Reset ${NAMES[at]}` })).toHaveCount(0);
    }
  });

  test("#3454: a theme's own code color is set by the theme, changes here, and resets a step at a time", async ({
    page,
  }) => {
    const editor = await openEditor(page, true);
    await expect(editor.getByText(/^\d+ more colors are set in Advanced\.$/)).toBeVisible();
    const count = Number(
      (await editor.getByText(/more colors are set in Advanced/).textContent())!.split(" ")[0],
    );
    await editor.getByRole("radio", { name: "Advanced" }).click();
    const row = editor.locator('[data-color="--code-keyword"]');
    const source = row.locator("p").first();
    const field = row.getByLabel("Keywords color", { exact: true });
    const reset = row.getByRole("button", { name: "Reset Keywords" });
    await expect(source).toHaveText("Set by this theme");
    await field.fill("#ffd166");
    await expect(source).toHaveText("Set here · was set by this theme");
    await settle(page);
    await expect(page.locator("html")).toHaveCSS("--code-keyword", "#ffd166");
    await reset.click();
    await expect(source).toHaveText("Set by this theme");
    await expect(page.locator("html")).toHaveCSS("--code-keyword", OWN.dark["--code-keyword"]!);
    await reset.click();
    await expect(source).toHaveText("From Accent");
    await expect(reset).toHaveCount(0);
    await settle(page);
    await expect(page.locator("html")).not.toHaveCSS("--code-keyword", OWN.dark["--code-keyword"]!);
    await editor.getByRole("radio", { name: "Simple" }).click();
    await expect(editor.getByText(`${count - 1} more colors are set in Advanced.`)).toBeVisible();
  });
});
