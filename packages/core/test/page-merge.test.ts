import { expect, it } from "vitest";
import { mergePageValues, PAGE_CHANGED } from "../src/index.ts";

const conflict = { refused: PAGE_CHANGED };

it("#7032: JSON merges only edits with an unambiguous common base", () => {
  const cases = [
    [{ a: 1, b: 2 }, { a: 3 }, { a: 1, b: 2, c: null }, { a: 3, c: null }],
    [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ],
    [
      [{ id: 1, n: 0 }, { id: 2 }],
      [{ id: 2 }, { id: 1, n: 0 }],
      [{ id: 1, n: 1 }, { id: 2 }],
      [{ id: 2 }, { id: 1, n: 1 }],
    ],
    [
      [{ id: "a" }],
      [{ id: "a" }, { id: "b" }],
      [{ id: "a", done: true }],
      [{ id: "a", done: true }, { id: "b" }],
    ],
    [[{ id: 1 }, { id: 2 }], [{ id: 2 }], [{ id: 1 }, { id: 2, n: 1 }], [{ id: 2, n: 1 }]],
    [
      [{ id: 1 }],
      [{ id: 2 }, { id: 1 }],
      [{ id: 1, done: true }],
      [{ id: 2 }, { id: 1, done: true }],
    ],
    [
      [{ id: 1 }],
      [{ id: 1 }, { id: 2 }],
      [{ id: 1 }, { id: 3 }],
      [{ id: 1 }, { id: 3 }, { id: 2 }],
    ],
    [
      [{ id: 1 }, { id: 2 }, { id: 3 }],
      [{ id: 2 }, { id: 1 }, { id: 3 }],
      [{ id: 3 }, { id: 1 }, { id: 2 }],
      undefined,
    ],
    [[{ id: 1 }], [], [{ id: 1, n: 1 }], undefined],
    [[{ id: 1 }, { id: 1 }], [{ id: 1, a: 1 }, { id: 1 }], [{ id: 1 }, { id: 1, b: 1 }], undefined],
    [[1, 2], [1, 2, 3], [2, 2], undefined],
    [{ a: 1 }, {}, { a: 2 }, undefined],
    [0, 1, 2, undefined],
    [{ a: null }, { a: 1 }, { a: 1 }, { a: 1 }],
  ] as const;
  for (const [base, mine, theirs, expected] of cases) {
    const value = (item: unknown): [string, string][] => [["list", JSON.stringify(item)]];
    const merged = mergePageValues(value(theirs), value(base), value(mine));
    if ("refused" in merged) {
      expect(merged).toEqual(conflict);
      expect(expected).toBeUndefined();
    } else expect(JSON.parse(merged[0]![1])).toEqual(expected);
  }
});

it("#7032: a tick stays on its item in a list without ids, in either order", () => {
  const a = { name: "A", done: false };
  const b = { name: "B", done: false };
  const tick = { ...a, done: true };
  const other = { ...b, done: true };
  const value = (items: readonly unknown[]): [string, string][] => [
    ["packing", JSON.stringify({ items })],
  ];
  const base = value([a, b]);
  const left = value([tick, b]);
  for (const [changed, expected] of [
    [[b, a], conflict],
    [[{ name: "C", done: false }, b], conflict],
    [[a, other], value([tick, other])],
  ] as const) {
    const right = value(changed);
    expect.soft(mergePageValues(left, base, right)).toEqual(expected);
    expect.soft(mergePageValues(right, base, left)).toEqual(expected);
  }
});

it("#7032: a lone surrogate counts as a replacement character in a saved page", () => {
  const text = "x".repeat(32762) + "\ud800界";
  expect(mergePageValues([], [], [["k", text]])).toEqual({
    refused: "A page keeps at most 32 KB of text.",
  });
});
