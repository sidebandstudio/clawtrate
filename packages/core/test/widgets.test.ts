import { describe, expect, it } from "vitest";
import {
  showWidget,
  WidgetProblem,
  widgetPart,
  type WidgetBlock,
  type WidgetData,
  type WidgetDesign,
  type WidgetValues,
} from "../src/widgets.ts";
import { BUTTON_CONTROLS, NOW, SAMPLES } from "./widget-samples.ts";

const small = (block: WidgetBlock, values: WidgetValues = {}) =>
  showWidget({ name: "Test", sizes: { small: block } }, { values }, NOW).moments[0]!.sizes.small;

describe("#7457: a widget a bot designed", () => {
  it.each(Object.keys(SAMPLES))("draws the sample %s with no path left in it", (name) => {
    const { design, data } = SAMPLES[name]!;
    const shown = showWidget(design, data, NOW);
    expect(Object.keys(shown.moments[0]!.sizes).sort()).toEqual(Object.keys(design.sizes).sort());
    expect(JSON.stringify(shown.moments)).not.toMatch(/\{[a-z.]+\}/i);
  });

  it("fills in words, and a value given whole keeps its kind", () => {
    expect(
      small({ type: "text", text: "{a.b} of {total}" }, { a: { b: 1250 }, total: 2000 }),
    ).toEqual({ type: "text", text: "1,250 of 2,000", style: "body", tone: "plain", lines: 1 });
    expect(small({ type: "meter", value: "{n}", max: "{of}" }, { n: 3, of: 4 })).toMatchObject({
      part: 0.75,
    });
  });

  it("shows a dash for a value that is missing, and never its path", () => {
    expect(small({ type: "text", text: "{gone} lb" })).toMatchObject({ text: "– lb" });
  });

  it("reads a row's own values first, then the widget's", () => {
    const block: WidgetBlock = {
      type: "list",
      each: "rows",
      row: { type: "text", text: "{name} {unit}" },
    };
    expect(
      small(block, { unit: "kg", rows: [{ name: "Oats" }, { name: "Rye", unit: "g" }] }),
    ).toMatchObject({ items: [{ text: "Oats kg" }, { text: "Rye g" }] });
  });

  it("leaves out a block whose `when` has nothing, and says what an empty list says", () => {
    const text: WidgetBlock = { type: "text", text: "Late", when: "late" };
    expect(small({ type: "column", items: [text] }, { late: 0 })).toMatchObject({ items: [] });
    expect(
      small({ type: "column", items: [{ ...text, when: "!late" }] }, { late: 0 }),
    ).toMatchObject({
      items: [{ text: "Late" }],
    });
    const list: WidgetBlock = { type: "list", each: "rows", row: text, empty: "Nothing today" };
    expect(small(list, { rows: [] })).toMatchObject({ text: "Nothing today", tone: "quiet" });
  });

  it("lays later values over the first, and a moment already past is the one in force", () => {
    const shown = showWidget(
      { name: "Test", sizes: { small: { type: "text", text: "{a.x} {a.y}" } } },
      {
        values: { a: { x: 1, y: 1 } },
        later: [
          { at: NOW + 120_000, values: { a: { y: 3 } } },
          { at: NOW - 60_000, values: { a: { x: 2 } } },
        ],
      },
      NOW,
    );
    expect(shown.moments.map(({ at, sizes }) => [at - NOW, sizes.small])).toMatchObject([
      [0, { text: "2 1" }],
      [120_000, { text: "2 3" }],
    ]);
  });

  it.each<[string, WidgetBlock, WidgetValues, string]>([
    ["a sum in a path", { type: "text", text: "{a + 1}" }, { a: 1 }, "A path does no sums"],
    ["an unknown icon", { type: "icon", icon: "rocket" as never }, {}, "isn't one of"],
    ["an unknown block", { type: "image" } as never, {}, "isn't a kind of block"],
    ["words for a number", { type: "meter", value: "{n}" }, { n: "half" }, "needs a number"],
    [
      "a time with no zone",
      { type: "time", at: "{t}", show: "left" },
      { t: "2027-01-05T09:30" },
      "needs a time",
    ],
    [
      "a list that isn't one",
      { type: "list", each: "n", row: { type: "line" } },
      { n: 1 },
      "isn't a list",
    ],
  ])("says where %s is wrong", (_, block, values, says) => {
    expect(() => small(block, values)).toThrow(WidgetProblem);
    expect(() => small(block, values)).toThrow(says);
    expect(() => small(block, values)).toThrow("sizes.small");
  });

  it("draws a stage of several as a bar in parts, and marks a list's rows as its rows", () => {
    expect(
      small({ type: "meter", value: "{at}", max: 4, shape: "steps" }, { at: 3 }),
    ).toMatchObject({
      shape: "bar",
      steps: 4,
      part: 0.75,
    });
    expect(
      small({ type: "list", each: "rows", row: { type: "line" } }, { rows: ["a"] }),
    ).toMatchObject({
      type: "column",
      list: true,
    });
  });

  it("refuses more blocks than a widget can draw", () => {
    const row: WidgetBlock = {
      type: "row",
      items: Array.from({ length: 12 }, () => ({ type: "line" as const })),
    };
    const rows = Array.from({ length: 8 }, () => 1);
    expect(() => small({ type: "list", each: "rows", row }, { rows })).toThrow("Show fewer rows");
  });

  it("fills a meter by itself between two times", () => {
    const design = { type: "meter", shape: "ring", from: "{a}", to: "{b}" } as const;
    const meter = small(design, { a: NOW, b: NOW + 4000 });
    if (meter?.type !== "meter") throw new Error("not a meter");
    expect([-1, 0, 1000, 9000].map((after) => widgetPart(meter, NOW + after))).toEqual([
      0, 0, 0.25, 1,
    ]);
    expect(() => small(design, { a: NOW, b: NOW })).toThrow("has to be after from");
    expect(() => small({ type: "meter", from: "{a}" }, { a: NOW })).toThrow(".to: needs a time");
  });

  it("says when a list's rows start with something short, so that the rest lines up", () => {
    const list = (first: string) =>
      small(
        {
          type: "list",
          each: "rows",
          row: {
            type: "row",
            items: [
              { type: "text", text: "{a}" },
              { type: "text", text: "{b}" },
            ],
          },
        },
        {
          rows: [
            { a: "9:30", b: "Dentist" },
            { a: first, b: "Lunch" },
          ],
        },
      );
    expect(list("12:15")).toMatchObject({ leads: true });
    expect(list("A quarter past twelve")).not.toHaveProperty("leads");
  });

  it("fills in what a button says, and refuses one where iOS has a single tap", () => {
    const button = { type: "button", text: "Swap it", say: "Swap {dish}", icon: "repeat" } as const;
    const shown = (size: "small" | "medium", block: WidgetBlock = button) =>
      showWidget({ name: "Dinner", sizes: { [size]: block } }, { values: { dish: "soup" } }, NOW)
        .moments[0]!.sizes[size];
    expect(shown("medium")).toEqual({
      type: "button",
      text: "Swap it",
      say: "Swap soup",
      icon: "repeat",
      symbol: "arrow.trianglehead.2.clockwise",
    });
    expect(() => shown("small")).toThrow("is for medium and large");
    for (const control of BUTTON_CONTROLS) {
      expect(() =>
        showWidget(
          { name: "Dinner", sizes: { medium: button } },
          { values: { dish: "soup" + control } },
          NOW,
        ),
      ).toThrow("control");
      expect(() => shown("medium", { ...button, say: "Swap" + control })).toThrow("control");
      expect(() => shown("medium", { ...button, text: "Swap" + control })).toThrow("control");
    }
    expect(() => shown("medium", { ...button, say: " " })).toThrow("needs words on it");
    expect(() => shown("medium", { ...button, say: "{dish} ".repeat(50) })).toThrow("over 200");
  });

  it("refuses a value of the wrong kind in words, and never shows a hole", () => {
    const wrong = ["two", -1, null, {}, [], true, Number.NaN];
    const problems = new Set<string>();
    /** Every copy of `value` with one of its parts replaced. */
    const spoiled = function* (value: unknown): Generator<unknown> {
      if (typeof value !== "object" || value === null) return;
      for (const key of Object.keys(value)) {
        const part = (value as Record<string, unknown>)[key];
        const put = (next: unknown) =>
          Array.isArray(value) ? value.with(Number(key), next) : { ...value, [key]: next };
        for (const each of wrong) yield put(each);
        for (const each of spoiled(part)) yield put(each);
      }
    };
    const holes = (value: unknown): boolean =>
      typeof value === "object" && value !== null
        ? Object.values(value).some(holes)
        : value === null || (typeof value === "number" && !Number.isFinite(value));
    for (const { design, data } of Object.values(SAMPLES)) {
      for (const each of spoiled(design)) {
        try {
          if (holes(showWidget(each as WidgetDesign, data, NOW))) problems.add("a hole");
        } catch (error) {
          if (!(error instanceof WidgetProblem)) problems.add(String(error));
        }
      }
      for (const each of spoiled(data)) {
        try {
          if (holes(showWidget(design, each as WidgetData, NOW))) problems.add("a hole");
        } catch (error) {
          if (!(error instanceof WidgetProblem)) problems.add(String(error));
        }
      }
    }
    expect([...problems]).toEqual([]);
  });
});

it("#7457: widgets refuse invalid dates and numbers too large to draw", () => {
  const block = { type: "time", at: 1.8e18, show: "clock" } as const;
  expect(() => small(block)).toThrow("needs a time");
  expect(() =>
    small({
      type: "chart",
      points: [
        ["a", -1e308],
        ["b", 1e308],
      ],
    }),
  ).toThrow("points");
  expect(() =>
    showWidget(
      { name: "Test", sizes: { small: { type: "line" } }, freshMinutes: 1e308 },
      { values: {} },
      NOW,
    ),
  ).toThrow("freshMinutes");
});

it("#7457: a full line stops reading substitutions beyond the visible text", () => {
  let reads = 0;
  const values = {
    get word() {
      reads++;
      return "水".repeat(800);
    },
  };
  expect(small({ type: "text", text: "{word}".repeat(100) }, values)).toMatchObject({
    text: "水".repeat(199) + "…",
  });
  // The size check reads the data once, then the first word fills the line.
  expect(reads).toBeLessThan(4);
});
