// Two handed-over text files whose changed lines' words take more than the comparison's steps
// (#1583, F-638): the comparison says they are too different, never draws some changed lines
// marked and the rest not, and Swap shows the same comparison from the other side. The compare
// scene's notes are read as made-up lines of signs, each sign a piece of its line's words:
// twelve lines a file spend the steps, one line does not.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NOTES = "trail-notes.md";
const TOO_DIFFERENT = "These files are too different to compare line by line.";

/** `count` lines of 380 `sign`s: within `MAX_LINE_WORDS` a line, so their words are compared. */
const signs = (sign: string, count: number) => Array<string>(count).fill(sign.repeat(380));
/**
 * Two files that pair their lines one way round and not the other: "start", twelve `+` lines and
 * "end" against twelve `-` lines, "end" and "start". With the `+` file first, "end" is kept and
 * eleven pairs of sign lines spend the steps; with the `-` file first, "start" is kept and no line
 * is paired.
 */
const PLUS_FIRST = ["start", ...signs("+", 12), "end"].join("\n");
const MINUS_FIRST = [...signs("-", 12), "end", "start"].join("\n");

const reader = (page: Page) => page.getByTestId("artifact-reader");

type Fixture = {
  clawtrateFixture: {
    getState(): {
      transcripts: Record<
        string,
        { items: Array<{ files?: Array<{ name: string; artifactId: string | null }> }> }
      >;
    };
    invoke(command: { type: string; artifactId?: string }): Promise<unknown>;
  };
};

/** The compare scene with the notes read as `lines` lines of signs: the first sent `-`, others `+`. */
const openSigns = (page: Page, lines: number) =>
  openPair(page, signs("-", lines).join("\n"), signs("+", lines).join("\n"));

/**
 * The compare scene with the first notes sent read as `first`, on the − side, and the others as
 * `second`, the open one among them; then compared.
 */
async function openPair(page: Page, first: string, second: string) {
  await openFixture(page, `scene=artifact-compare&${OTTO_DISK}&panel=closed`, "dark");
  await page.evaluate(
    ({ first, second, name }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      const notes = fixture
        .getState()
        .transcripts["agent:otto:disk-space"]!.items.flatMap((item) => item.files ?? [])
        .filter((file) => file.name === name)
        .map((file) => file.artifactId);
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type !== "readChatFile" || !notes.includes(command.artifactId ?? null))
          return invoke(command);
        const data = command.artifactId === notes[0] ? first : second;
        return Promise.resolve({
          status: "content",
          mimeType: "text/markdown",
          bytes: data.length,
          transfer: { id: null, chunks: 1, data: btoa(data) },
        });
      };
    },
    { first, second, name: NOTES },
  );
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(NOTES, { exact: true }) })
    .nth(1)
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page).locator(".reader-body")).toBeVisible({ timeout: 20_000 });
  // "Compare with…": in the head when it has room, else in More; the first notes sent.
  const button = reader(page).getByTestId("reader-compare");
  if (await button.isVisible()) await button.click();
  else {
    await reader(page).getByTestId("reader-more").click();
    await page.getByRole("menuitem", { name: "Compare with…" }).click();
  }
  await reader(page).locator(".compare-choice").nth(1).click();
}

for (const size of [WIDE, PHONE])
  test.describe(`compare word budget ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-638: two files whose changed lines' words take more than the comparison's steps say they are too different, and draw none of their lines", async ({
      page,
    }) => {
      await openSigns(page, 12);
      await expect(reader(page).getByTestId("compare-sentence")).toHaveText(
        "These files are too different to compare line by line.",
      );
      await expect(reader(page).getByTestId("compare-lines")).toHaveCount(0);
      await expect(reader(page).locator(".compare-count")).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
    });

    test("F-638: Swap shows the same comparison from the other side: two files too different one way round stay so swapped, and swapped back", async ({
      page,
    }) => {
      await openPair(page, PLUS_FIRST, MINUS_FIRST);
      const sides = reader(page).locator(".compare-sides p");
      const sentence = reader(page).getByTestId("compare-sentence");
      const swap = reader(page).getByRole("button", { name: "Swap" });
      await expect(sentence).toHaveText(TOO_DIFFERENT);
      const [minus, plus] = (await sides.allTextContents()).map((side) => side.slice(2));
      for (const [first, second] of [
        [plus, minus],
        [minus, plus],
      ]) {
        await swap.click();
        await expect(sides).toHaveText([`− ${first}`, `+ ${second}`]);
        await expect(sentence).toHaveText(TOO_DIFFERENT);
        await expect(reader(page).getByTestId("compare-lines")).toHaveCount(0);
        await expect(swap).toBeFocused();
      }
    });

    test("F-638: Swap shows the same comparison from the other side: two files compared one way round stay compared swapped, the same line kept, and swapped back exactly", async ({
      page,
    }) => {
      await openPair(page, MINUS_FIRST, PLUS_FIRST);
      const compare = reader(page).getByTestId("compare");
      const count = compare.locator(".compare-count");
      const swap = compare.getByRole("button", { name: "Swap" });
      // "start" kept, each file's other lines only in it, each line with its own number.
      const minusFirst = [
        ...Array.from({ length: 12 }, (_, at) => `del ${at + 1} -×380`),
        "del 13 end",
        "same 14 start",
        ...Array.from({ length: 12 }, (_, at) => `add ${at + 2} +×380`),
        "add 14 end",
      ];
      const plusFirst = [
        ...Array.from({ length: 12 }, (_, at) => `add ${at + 1} -×380`),
        "add 13 end",
        "same 1 start",
        ...Array.from({ length: 12 }, (_, at) => `del ${at + 2} +×380`),
        "del 14 end",
      ];
      await expect(count).toContainText(/^13 added, 13 removed/);
      await expect.poll(() => drawnRows(page)).toEqual(minusFirst);
      await swap.click();
      await expect(count).toContainText(/^13 added, 13 removed/);
      await expect.poll(() => drawnRows(page)).toEqual(plusFirst);
      await expect(swap).toBeFocused();
      await swap.click();
      await expect(count).toContainText(/^13 added, 13 removed/);
      await expect.poll(() => drawnRows(page)).toEqual(minusFirst);
      await expect(swap).toBeFocused();
    });
  });

/** Each row drawn, as its kind, its number and its text: a line of signs as its sign and length. */
const drawnRows = (page: Page) =>
  reader(page)
    .locator(".diff-line")
    .evaluateAll((lines) =>
      lines.map((line) => {
        const text = line
          .querySelector(".lc")!
          .textContent!.replace(/^Only in the (first|second) file: /, "");
        const shown = text.length > 20 ? `${text[0]}×${text.length}` : text;
        return `${line.getAttribute("data-kind")} ${line.querySelector(".ln")!.textContent} ${shown}`;
      }),
    );

test.describe("compare word budget behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-638: one pair of those lines is within the steps: compared, each line marked as changed throughout", async ({
    page,
  }) => {
    await openSigns(page, 1);
    const compare = reader(page).getByTestId("compare");
    await expect(compare.locator(".compare-count")).toContainText(/^1 added, 1 removed/);
    await expect(compare.locator('.diff-line[data-kind="del"] del')).toHaveText("-".repeat(380));
    await expect(compare.locator('.diff-line[data-kind="add"] ins')).toHaveText("+".repeat(380));
    await expect(reader(page).getByTestId("compare-sentence")).toHaveCount(0);
    // Swapped, the other file is on the − side, and its line's marks go with it.
    await compare.getByRole("button", { name: "Swap" }).click();
    await expect(compare.locator(".compare-count")).toContainText(/^1 added, 1 removed/);
    await expect(compare.locator('.diff-line[data-kind="del"] del')).toHaveText("+".repeat(380));
    await expect(compare.locator('.diff-line[data-kind="add"] ins')).toHaveText("-".repeat(380));
  });
});
