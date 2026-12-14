// Find in the reader with Greek sigma (F-629, #1490). Ctrl+F with focus in the reader, then `Σ`,
// marks the last letter of `ΟΣ`, which lowercasing a whole line turns into the final `ς`; `σ` and
// `ς` mark the same letters, and `ΟΣ` and `ος` the same pairs. A line holding "İ", whose lowercase
// is longer, is folded letter by letter and is marked alike, and on a line with letters outside
// the Basic Multilingual Plane each mark stays on its own letters. The lines are made up here and
// handed over as the bytes of the `artifact-read` scene's trip-notes.txt.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

/** Folded whole; folded letter by letter, after "İ"; between Deseret letters; with no sigma. */
const LINES = ["ΟΔΟΣ ΣΟΦΟΣ", "İ ΟΔΟΣ ΣΟΦΟΣ", "𐐀 ος οσ ΟΣ𐐀", "Ridge LOOP"];

/** Each place `pattern` is in the lines: its line, its offset in the line, and its letters. */
const places = (pattern: RegExp) =>
  LINES.flatMap((line, at) =>
    [...line.matchAll(pattern)].map((match) => `${at}:${match.index}:${match[0]}`),
  );

const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Find in this file" });
const count = (page: Page) => reader(page).getByTestId("reader-find").getByRole("status");

/** The scene's trip-notes.txt reads as `text` from now on: the host's own answer, other bytes. */
async function handOver(page: Page, text: string) {
  await page.evaluate((data) => {
    type Bridge = {
      invoke: (command: { type: string; artifactId?: string }) => Promise<unknown>;
      getState: () => {
        transcripts: Record<
          string,
          { items: Array<{ files?: Array<{ name: string; artifactId: string | null }> }> }
        >;
      };
    };
    const bridge = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
    const ids = new Set(
      Object.values(bridge.getState().transcripts)
        .flatMap((transcript) => transcript.items)
        .flatMap((item) => item.files ?? [])
        .filter((file) => file.name === "trip-notes.txt")
        .map((file) => file.artifactId),
    );
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = (command) =>
      command.type === "readChatFile" && ids.has(command.artifactId ?? null)
        ? Promise.resolve({
            status: "content",
            mimeType: "text/plain",
            bytes: atob(data).length,
            transfer: { id: null, chunks: 1, data },
          })
        : invoke(command);
  }, Buffer.from(text, "utf8").toString("base64"));
}

/** The reader's marks in the text's order, and the current one, each placed as `places` does. */
const marks = (page: Page) =>
  page.evaluate(() => {
    const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    const lines = [...document.querySelectorAll('[data-testid="artifact-reader"] .lc')];
    const place = (range: Range) => {
      const line = range.startContainer.parentElement!.closest(".lc")!;
      const before = document.createRange();
      before.setStart(line, 0);
      before.setEnd(range.startContainer, range.startOffset);
      return `${lines.indexOf(line)}:${before.toString().length}:${range.toString()}`;
    };
    const current = [...(registry.get("clawtrate-reader-find-current") ?? [])][0];
    return {
      all: [...(registry.get("clawtrate-reader-find") ?? [])].map(place),
      current: current ? place(current) : null,
    };
  });

test.describe("#1490: reader find, Greek sigma", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-629: Ctrl+F then Σ marks every sigma, the final ς too, each on its own letters, as σ, ς, ΟΣ and ος do", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-read&${OTTO_DISK}&panel=closed`, "dark");
    await handOver(page, LINES.join("\n"));
    await opener(page, "trip-notes.txt").click();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await expect(reader(page).locator(".lc")).toHaveText(LINES);

    await reader(page).locator(".reader-body").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("Σ");
    const sigmas = places(/[Σσς]/g);
    expect(sigmas).toHaveLength(9);
    await expect(count(page)).toHaveText(`1 of ${sigmas.length}`);
    expect(await marks(page)).toEqual({ all: sigmas, current: sigmas[0] });
    await page.keyboard.press("Enter");
    await expect(count(page)).toHaveText(`2 of ${sigmas.length}`);
    expect((await marks(page)).current).toBe(sigmas[1]);

    const pairs = places(/[Οο][Σσς]/g);
    for (const [query, want] of [
      ["σ", sigmas],
      ["ς", sigmas],
      ["ΟΣ", pairs],
      ["ος", pairs],
      ["loop", ["3:6:LOOP"]],
    ] as const) {
      // A word that matches nothing between each, so every count is a new search's.
      await field(page).fill("Ξ");
      await expect(count(page)).toHaveText("No matches");
      expect(await marks(page)).toEqual({ all: [], current: null });
      await field(page).fill(query);
      await expect(count(page)).toHaveText(`1 of ${want.length}`);
      expect(await marks(page)).toEqual({ all: want, current: want[0] });
    }
  });
});
