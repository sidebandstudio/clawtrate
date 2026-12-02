// Two handed-over text files whose changed lines' words take more than the comparison's steps
// (#1583, F-638): the comparison says they are too different, never draws some changed lines
// marked and the rest not. The compare scene's notes are read as made-up lines of signs, each
// sign a piece of its line's words: twelve lines a file spend the steps, one line does not.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NOTES = "trail-notes.md";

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

/**
 * The compare scene with the notes read as `lines` lines of 380 signs: the first sent all `-`,
 * the others all `+`. Within `MAX_LINE_WORDS` a line, so their words are compared.
 */
async function openSigns(page: Page, lines: number) {
  await openFixture(page, `scene=artifact-compare&${OTTO_DISK}&panel=closed`, "dark");
  await page.evaluate(
    ({ lines, name }) => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      const notes = fixture
        .getState()
        .transcripts["agent:otto:disk-space"]!.items.flatMap((item) => item.files ?? [])
        .filter((file) => file.name === name)
        .map((file) => file.artifactId);
      const text = (sign: string) => Array(lines).fill(sign.repeat(380)).join("\n");
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type !== "readChatFile" || !notes.includes(command.artifactId ?? null))
          return invoke(command);
        const data = text(command.artifactId === notes[0] ? "-" : "+");
        return Promise.resolve({
          status: "content",
          mimeType: "text/markdown",
          bytes: data.length,
          transfer: { id: null, chunks: 1, data: btoa(data) },
        });
      };
    },
    { lines, name: NOTES },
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
  });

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
  });
});
