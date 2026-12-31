// How many of a waiting message's files show under its words (`ShelfFiles`), by their widths alone.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { filesThatFit, ShelfFiles } from "../src/ShelfFiles.tsx";

const row = { more: 40, gap: 10, room: 200 };

describe("#6306: the files under a waiting message", () => {
  it("#6306: all show when they stand in two lines", () => {
    expect(filesThatFit([200], row)).toBe(1);
    expect(filesThatFit([95, 95, 95, 95], row)).toBe(4);
  });

  it("#6306: with more than two lines, the last ones give way to their number", () => {
    // Two and one, and the number beside it.
    expect(filesThatFit([95, 95, 95, 95, 95], row)).toBe(3);
    expect(filesThatFit([60, 60, 60, 60, 60, 60, 60], row)).toBe(5);
    expect(
      filesThatFit(
        Array.from({ length: 20 }, () => 95),
        row,
      ),
    ).toBe(3);
  });

  it("#6306: one wider than the row counts as a line, and the first always shows", () => {
    expect(filesThatFit([500, 500], row)).toBe(2);
    expect(filesThatFit([500, 500, 500], row)).toBe(1);
    expect(filesThatFit([500, 60, 60, 60, 60], row)).toBe(3);
  });
});

it("#6484: queued copies keep their positions across other files and the surviving file stands alone", () => {
  const map = { fileName: "café.txt", mimeType: "text/plain", sizeBytes: 15 };
  const show = (files: (typeof map)[]) =>
    renderToStaticMarkup(createElement(ShelfFiles, { files })).replace(/<[^>]*>/g, "");
  expect(
    show([
      map,
      { ...map, fileName: "blank.txt", sizeBytes: 0 },
      { ...map, fileName: "cafe\u0301.txt" },
    ]),
  ).toContain("café.txt 1 of 2 · 15 B blank.txt 0 B cafe\u0301.txt 2 of 2 · 15 B");
  expect(show([map])).toContain("café.txt 15 B");
});
