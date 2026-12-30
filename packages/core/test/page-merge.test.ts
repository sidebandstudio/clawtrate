import { expect, it } from "vitest";
import { mergePageValues, PAGE_CHANGED, type PageValues } from "../src/index.ts";

const conflict = { refused: PAGE_CHANGED };

it("#7032: a repeated storage key uses its last value on both sides of a write", () => {
  const values = (last: string): [string, string][] => [
    ["n", "old"],
    ["n", last],
  ];
  expect(mergePageValues(values("1"), values("1"), values("2"))).toEqual([["n", "2"]]);
  expect(mergePageValues(values("3"), values("1"), values("2"))).toEqual(conflict);
});

it("#7032: JSON merges only edits with an unambiguous common base", () => {
  const cases = [
    [
      [null, false, true],
      [true, false, true],
      [null, true, true],
      [true, true, true],
    ],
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

it.each(["one key", "separate keys"])(
  "#7032: moving a card on a board with %s never duplicates or restores it",
  (layout) => {
    function board(a: number[], b: number[], c: number[], notes: number[] = []): PageValues {
      const cards = (ids: number[]) => ids.map((id) => ({ id }));
      const columns = { a: cards(a), b: cards(b), c: cards(c), notes: cards(notes) };
      return layout === "one key"
        ? [["board", JSON.stringify(columns)]]
        : Object.entries(columns).map(([key, list]) => [key, JSON.stringify(list)]);
    }
    const empty = board([], [], []);
    const base = board([1], [], []);
    const left = board([], [1], []);
    const right = board([], [], [1]);
    expect.soft(mergePageValues(left, base, right)).toEqual(conflict);
    expect.soft(mergePageValues(right, base, left)).toEqual(conflict);
    expect.soft(mergePageValues(empty, base, left)).toEqual(conflict);
    const withNote = board([1], [], [], [1]);
    const moved = board([], [1], [], [1]);
    expect.soft(mergePageValues(moved, withNote, right)).toEqual(conflict);
    expect.soft(mergePageValues(right, withNote, moved)).toEqual(conflict);
    expect(mergePageValues(moved, withNote, left)).toEqual(left);
    expect(mergePageValues(left, base, left)).toEqual(left);
    expect(mergePageValues(base, base, left)).toEqual(left);
    expect(mergePageValues(base, base, empty)).toEqual(empty);
    expect(mergePageValues(empty, empty, base)).toEqual(base);
    expect(mergePageValues(board([3], [], []), empty, board([], [3], []))).toEqual(
      board([3], [3], []),
    );
  },
);

it.each(["id", "position"])("#7032: a move follows a nested column by %s", (by) => {
  function board(at: string, reverse = false): PageValues {
    const columns = ["a", "b"].map((name) => ({
      [by === "id" ? "id" : "name"]: name,
      cards: name === at ? [{ id: 1 }] : [],
    }));
    return [["board", JSON.stringify(reverse ? columns.reverse() : columns)]];
  }
  const removed = board("");
  expect(mergePageValues(removed, board("a"), board("b", by === "id"))).toEqual(conflict);
  if (by === "id")
    expect(mergePageValues(removed, board("a"), board("a", true))).toEqual(board("", true));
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

it.each([
  ["reordered duplicates", '["A","B","A"]', '["B","A","A"]', '["A","A","B"]'],
  ["overlapping additions", "[]", '[{"id":1},{"id":2}]', '[{"id":2}]'],
  ["different number spellings", "1", "1.0", "1.00"],
  ["underflow", '{"n":1e-400}', '{"n":1e-400,"a":1}', '{"n":1e-400,"b":1}'],
  ["duplicate keys", '{"a":1,"a":2}', '{"a":2,"b":1}', '{"a":2,"c":1}'],
])("#7032: both save orders require review for %s", (_, base, a, b) => {
  const value = (text: string): [string, string][] => [["k", text]];
  expect.soft(mergePageValues(value(a), value(base), value(b))).toEqual(conflict);
  expect.soft(mergePageValues(value(b), value(base), value(a))).toEqual(conflict);
});

it("#7032: a page keeps __proto__ as an ordinary JSON property", () => {
  expect(
    mergePageValues(
      [["k", '{"__proto__":2}']],
      [["k", '{"__proto__":1}']],
      [["k", '{"__proto__":1,"b":3}']],
    ),
  ).toEqual([["k", '{"__proto__":2,"b":3}']]);
});
