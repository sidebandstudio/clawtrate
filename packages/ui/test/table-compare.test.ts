import {
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
} from "@clawtrate/core";
import { expect, it } from "vitest";
import { contentPhase } from "../src/work/ArtifactReader.tsx";
import { compareTables, comparisonTable, shownValue } from "../src/work/table-compare.ts";

function read(text: string, name = "prices.csv") {
  const phase = contentPhase({ name, mimeType: null }, null, new TextEncoder().encode(text));
  if (phase.status !== "content") throw new Error(phase.status);
  return comparisonTable(name, phase);
}

function report(text: string, name?: string) {
  const table = read(text, name);
  if (typeof table === "string") throw new Error(table);
  return table;
}

it("#6367: matches 50 shuffled supplier rows by SKU and reports only the five changed rows", () => {
  const ids = Array.from({ length: 50 }, (_, i) => i + 1);
  const first = report(["SKU,Price", ...ids.map((id) => `${id},${id * 10}`)].join("\n"));
  const shuffled = ids.map((n) => ((n * 17) % 50) + 2);
  const second = report(
    [
      "Price\tSKU",
      ...shuffled.map((id) => `${id * 10 + Number([8, 24, 46].includes(id))}\t${id}`),
    ].join("\n"),
    "prices.tsv",
  );
  expect(compareTables(first, second, "")).toBeNull();
  expect(compareTables(first, second, "SKU")).toMatchObject({
    added: 1,
    removed: 1,
    edited: 3,
    changes: [
      { key: "1", before: 2, after: null, fields: [{ name: "Price", before: "10" }] },
      { key: "8", before: 9, after: 19, fields: [{ name: "Price", before: "80", after: "81" }] },
      {
        key: "24",
        before: 25,
        after: 17,
        fields: [{ name: "Price", before: "240", after: "241" }],
      },
      {
        key: "46",
        before: 47,
        after: 33,
        fields: [{ name: "Price", before: "460", after: "461" }],
      },
      { key: "51", before: null, after: 48, fields: [{ name: "Price", after: "510" }] },
    ],
  });
});

it("#6367: keeps the same changes on each page when swapping two shuffled reports", () => {
  const ids = ["1", "01", ...Array.from({ length: 50 }, (_, index) => "item-" + index)];
  const a = report(["SKU,Price", ...ids.map((id) => `${id},1`)].join("\n"));
  const b = report(["SKU,Price", ...ids.toReversed().map((id) => `${id},2`)].join("\n"));
  const order = (left: typeof a, right: typeof b) => {
    const result = compareTables(left, right, "SKU");
    if (!result || typeof result === "string") throw new Error("Expected two matching reports");
    return result.changes.map(({ key }) => key);
  };
  expect(order(a, b)).toHaveLength(52);
  expect(order(b, a)).toEqual(order(a, b));
});

it("#6367: ignores row and column order, keeping leading zeros, spaces and quoted line endings exact", () => {
  const a = report('SKU,Price,Note\r\n01,2.00,"one,\r\ntwo"\r\n1,2,');
  const b = report('Note,Price,SKU\n,2,1\n"one,\r\ntwo",2.00,01');
  expect(compareTables(a, b, "SKU")).toMatchObject({ changes: [] });
  const c = report('Note,Price,SKU\n,2,1\n"one,\ntwo", 2.00,01');
  expect(compareTables(a, c, "SKU")).toMatchObject({
    edited: 1,
    changes: [
      {
        key: "01",
        fields: [
          { name: "Price", before: "2.00", after: " 2.00" },
          { name: "Note", before: "one,\r\ntwo", after: "one,\ntwo" },
        ],
      },
    ],
  });
  expect(compareTables(c, a, "SKU")).toMatchObject({
    changes: [
      { before: 3, after: 2, fields: [{ name: "Note" }, { before: " 2.00", after: "2.00" }] },
    ],
  });
});

it("#6367: identifies duplicate, missing and ambiguous keys on either side without returning partial results", () => {
  const a = report("SKU,Price\nA,10\nB,20");
  for (const key of ["A", "", " ", " A", "B ", "B\u200b", "B\u202e"]) {
    const bad = report(`SKU,Price\nA,10\n${key},30`);
    expect(compareTables(a, bad, "SKU")).toMatch(/3 in the second file/);
    expect(compareTables(bad, a, "SKU")).toMatch(/3 in the first file/);
    expect(compareTables(a, bad, "Price")).toMatchObject({ added: 1, removed: 1 });
  }
});

it("#6367: invisible characters and extra spaces cannot align columns or rows and stay visible in changes", () => {
  const table = report("Item code,Price\nA B,10");
  expect(compareTables(table, table, "Item code")).toMatchObject({ changes: [] });
  for (const [gap, shown] of [
    ["\uFE0F", "\\uFE0F"],
    ["\u{E0100}", "\\u{E0100}"],
    ["\u034F", "\\u034F"],
    ["\u2800", "\\u2800"],
    ["\u00A0", "\\u00A0"],
    ["\u2028", "\\u2028"],
    ["  ", "\\u0020\\u0020"],
  ] as const) {
    expect(read(`Item${gap}code,Price`)).toMatch(/column names/);
    const other = report(`Item code,Price\nA${gap}B,10`);
    expect(compareTables(table, other, "Item code")).toMatch(/Row 2 in the second file/);
    expect(shownValue(`A${gap}B`)).toBe(`"A${shown}B"`);
    expect(shownValue(`A${shown}B`)).not.toBe(shownValue(`A${gap}B`));
  }
  expect(shownValue("A B")).toBe('"A B"');
  expect(shownValue(" A ")).toBe('"\\u0020A\\u0020"');
});

it("#6367: rejects two spellings of the same displayed heading or key", () => {
  expect(read("Café,Cafe\u0301\n1,2")).toMatch(/column names/);
  const a = report("Place,Price\nCafé,1");
  const b = report("Place,Price\nCafe\u0301,2");
  const both = report("Place,Price\nCafé,1\nCafe\u0301,2");
  expect(compareTables(a, b, "Place")).toMatch(/look the same/);
  expect(compareTables(both, both, "Place")).toMatch(/look the same/);
  expect(compareTables(a, a, "Place")).toMatchObject({ changes: [] });
});

it("#6367: refuses missing, repeated or different headings, malformed quoting and padded rows", () => {
  for (const text of [
    "",
    ",Price\n1,2",
    "SKU,SKU",
    "SKU, Price",
    "SKU,Price\n1",
    'SKU,Price\n1,"2',
    'SKU,Price\n"1"x,2',
    'SKU,Price\n1",2',
  ]) {
    expect(read(text)).toBeTypeOf("string");
  }
  expect(compareTables(report("SKU,Price"), report("SKU,Tax"), "SKU")).toMatch(
    /column names differ/,
  );
});

it("#6367: rejects every reader cut, including a hidden last column or a partial quoted field", () => {
  for (const text of [
    `SKU,Note\n1,"${"x".repeat(MAX_PREVIEW_CHARS)}"`,
    `SKU,Note\n1,"${"x\n".repeat(MAX_PREVIEW_LINES)}"`,
    "SKU,Price\n" + "A,2\n".repeat(MAX_TABLE_ROWS),
    Array.from({ length: MAX_TABLE_COLUMNS + 1 }, (_, i) => `c${i}`).join(","),
  ])
    expect(read(text)).toMatch(/Only part/);
});
