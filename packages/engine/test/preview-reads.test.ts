// The words a list shows of a long text are cut from its beginning (#5891): the same ones as from the
// whole text, with no more of it read than that takes.
import { afterEach, expect, it, vi } from "vitest";
import { cutAtWord } from "../src/tasks/commands.ts";
import { cutLine, PREVIEW_MAX_CHARS } from "../src/tasks/state.ts";

afterEach(() => vi.restoreAllMocks());

const FAMILY = "\u{1f469}\u200d\u{1f469}\u200d\u{1f466}";
const PIECES = ["Water", " ", "\n\n", "\t", "é", "e\u0301", FAMILY, "\u{1f33f}", "\u0007", "beds,"];
/** Made-up texts of many shapes, the same in every run. */
function* texts(): Generator<string> {
  let seed = 5891;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let at = 0; at < 400; at++)
    yield Array.from({ length: next(900) }, () => PIECES[next(PIECES.length)]).join("");
  yield " ".repeat(5_000) + "Late words " + FAMILY.repeat(300);
  yield FAMILY.repeat(2_000);
  yield "a".repeat(PREVIEW_MAX_CHARS);
  yield "a".repeat(PREVIEW_MAX_CHARS + 1);
  yield "";
}
/** The cut as it was first made: the whole text on one line, all its characters looked at. */
function fromAll(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const chars = Array.from(segmenter.segment(line), ({ segment }) => segment);
  if (chars.length <= max) return line;
  const spaces = chars.flatMap((each, at) => (/^\s+$/u.test(each) && at < max ? [at] : []));
  const last = spaces.at(-1) ?? 0;
  return `${chars
    .slice(0, last >= max / 2 ? last : max - 1)
    .join("")
    .trimEnd()}…`;
}

it("#5891: a preview is the one the whole text gives, character by character", () => {
  for (const text of texts())
    for (const max of [PREVIEW_MAX_CHARS, 7])
      expect(cutLine(text, max), JSON.stringify(text.slice(0, 60))).toBe(fromAll(text, max));
});

it("#5891: with no room at all, a cut is its mark alone", () => {
  for (const max of [0, -3]) expect(cutLine("Water the beds?", max)).toBe("…");
});

it("#5891: a preview of a long reply reads its beginning alone", () => {
  let read = 0;
  const { segment } = Intl.Segmenter.prototype;
  vi.spyOn(Intl.Segmenter.prototype, "segment").mockImplementation(function (
    this: Intl.Segmenter,
    text: string,
  ) {
    const all = segment.call(this, text);
    return {
      containing: (at?: number) => all.containing(at),
      *[Symbol.iterator]() {
        for (const each of all) {
          read += 1;
          yield each;
        }
      },
    } as unknown as Intl.Segments;
  });
  const words = "Water the beds, then the ferns at noon. ";
  const readOf = (cut: () => string) => {
    read = 0;
    cut();
    return read;
  };
  const short = readOf(() => cutLine(words.repeat(20), PREVIEW_MAX_CHARS));
  expect(readOf(() => cutLine(words.repeat(20_000), PREVIEW_MAX_CHARS))).toBe(short);
  expect(short).toBeLessThan(3 * PREVIEW_MAX_CHARS);
  expect(readOf(() => cutAtWord(words.repeat(20_000), PREVIEW_MAX_CHARS))).toBeLessThan(
    2 * PREVIEW_MAX_CHARS,
  );
});
