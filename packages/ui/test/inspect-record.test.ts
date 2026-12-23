// The record of the stylesheets (appearance/inspect/record.ts): specificity as Selectors Level 4
// counts it, selector lists split, shorthands as the color longhands they set, and the CSSOM read
// with only the conditions that hold now.
import { describe, expect, it } from "vitest";
import {
  containerQueryHolds,
  declaredIn,
  keyOf,
  partOf,
  pseudoOf,
  readStyleSheets,
  recordOf,
  specificityOf,
  splitSelectors,
  type SheetLike,
} from "../src/appearance/inspect/record.ts";
import { seeThrough } from "../src/appearance/inspect/elements.ts";

describe("#3362: specificity", () => {
  it.each([
    ["#side .item a", [1, 1, 1]],
    ["a:hover", [0, 1, 1]],
    ["a::before", [0, 0, 2]],
    ["p:first-line", [0, 0, 2]],
    ["*", [0, 0, 0]],
    ['[data-x="a,b"] > .y', [0, 2, 0]],
    [".a\\:b", [0, 1, 0]],
    [".\\31 0x", [0, 1, 0]],
    [":is(.a, #b) span", [1, 0, 1]],
    [":not(.a.b, p)", [0, 2, 0]],
    [".x:has(> img, .y .z)", [0, 3, 0]],
    [":where(#a .b) .c", [0, 1, 0]],
    [":where(.app) :is(.rail, nav) :not(:where(#x))", [0, 1, 0]],
    ["li:nth-child(2n + 1)", [0, 1, 1]],
    [":nth-child(2n of .a, #b)", [1, 1, 0]],
    [':root[data-theme="dark"]', [0, 2, 0]],
  ])("#3362: %s counts %j", (selector, expected) => {
    expect(specificityOf(selector)).toEqual(expected);
  });

  it("#3362: splits a selector list at its own commas only", () => {
    expect(splitSelectors('.a, :is(.b, .c) d,[x="1,2"],\n.e')).toEqual([
      ".a",
      ":is(.b, .c) d",
      '[x="1,2"]',
      ".e",
    ]);
  });
});

describe("#3362: the rule index", () => {
  it.each([
    [".rail .item", ".item"],
    [".a.b#x:hover", "#x"],
    ["nav > a:not(.on)", "a"],
    ['.msg[data-role="user"] .bubble', ".bubble"],
    ['[data-x="a b"]', "*"],
    [".x:has(> .y, #z)", ".x"],
    ["a::before", "a"],
    [":is(.a, .b)", "*"],
    [":root", "*"],
    ["svg|rect", "*"],
    [".a\\:b", ".a:b"],
    [".\\31 0x", ".10x"],
  ])("#3362: %s is tried on parts with %s", (selector, key) => {
    expect(keyOf(selector)).toBe(key);
  });
});

describe("#3362: the record", () => {
  it("#3362: keeps color and custom properties, each selector of a list on its own, shorthands as longhands", () => {
    const record = recordOf([
      {
        selector: ".a, .b:hover",
        declarations: [
          { property: "border", value: "1px solid var(--border)" },
          { property: "padding", value: "4px" },
          { property: "--ring", value: " var(--accent-line) " },
          { property: "border-inline-start-color", value: "var(--accent)", important: true },
        ],
      },
    ]);
    expect([...record.byProperty.keys()].sort()).toEqual([
      "--ring",
      "border-bottom-color",
      "border-left-color",
      "border-right-color",
      "border-top-color",
    ]);
    expect(record.byProperty.get("--ring")).toEqual([
      expect.objectContaining({
        selector: ".a",
        value: "var(--accent-line)",
        specificity: [0, 1, 0],
      }),
      expect.objectContaining({ selector: ".b:hover", specificity: [0, 2, 0] }),
    ]);
    // The logical longhand, written after the shorthand, is the physical one it paints.
    const left = record.byProperty.get("border-left-color")!;
    expect(left.map(({ value, important }) => [value, important])).toEqual([
      ["1px solid var(--border)", false],
      ["1px solid var(--border)", false],
      ["var(--accent)", true],
      ["var(--accent)", true],
    ]);
    expect(left[2]!.order).toBeGreaterThan(left[0]!.order);
    expect(record.size).toBe(2 * (4 + 1 + 1));
  });

  it("#3362: reads the CSSOM with only the conditions that hold now", () => {
    const style = (declared: Record<string, string>, longhands = Object.keys(declared)) =>
      Object.assign([...longhands], {
        getPropertyValue: (name: string) => declared[name]?.replace(" !important", "") ?? "",
        getPropertyPriority: (name: string) =>
          declared[name]?.endsWith("!important") ? "important" : "",
      });
    const rule = (
      selectorText: string,
      declared: Record<string, string>,
      longhands?: string[],
    ) => ({
      selectorText,
      style: style(declared, longhands),
    });
    class CSSStartingStyleRule {
      cssRules = [rule(".from", { color: "var(--accent)" })];
    }
    // Each kind of CSSOM rule, as the reading tells them apart.
    const sheets = [
      {
        cssRules: [
          // A shorthand naming a custom property leaves its longhands empty until substitution.
          rule(".rail", { background: "var(--bg-rail) !important" }, [
            "background-color",
            "background-image",
          ]),
          {
            media: { mediaText: "(max-width: 520px)" },
            cssRules: [rule(".narrow", { color: "red" })],
          },
          {
            media: { mediaText: "(hover: hover)" },
            cssRules: [rule(".wide", { color: "var(--text)" })],
          },
          {
            conditionText: "selector(:has(a))",
            cssRules: [rule(".has", { fill: "var(--accent)" })],
          },
          {
            containerName: "app",
            containerQuery: "(max-width: 687px)",
            conditionText: "app (max-width: 687px)",
            cssRules: [rule(".phone", { "--glyph": "var(--text-muted)" })],
          },
          new CSSStartingStyleRule(),
          { name: "spin", cssRules: [{ keyText: "from", style: style({ color: "red" }) }] },
        ],
      },
      {
        get cssRules(): never {
          throw new Error("another origin's sheet");
        },
      },
      { disabled: true, cssRules: [rule(".off", { color: "red" })] },
      { media: { mediaText: "print" }, cssRules: [rule(".print", { color: "red" })] },
    ] as unknown as SheetLike[];
    const record = readStyleSheets(sheets, {
      media: (text) => text === "(hover: hover)",
      supports: () => true,
    });
    const all = [...record.byProperty.values()].flat();
    expect(
      all.map(({ selector, property, value, important }) => [selector, property, value, important]),
    ).toEqual([
      [".rail", "background-color", "var(--bg-rail)", true],
      [".wide", "color", "var(--text)", false],
      [".has", "fill", "var(--accent)", false],
      [".phone", "--glyph", "var(--text-muted)", false],
    ]);
    expect(all[3]!.containers).toEqual([{ name: "app", query: "(max-width: 687px)" }]);
  });
});

describe("#3362: shorthands and pseudo-elements", () => {
  const style = (declared: Record<string, string>) =>
    Object.assign(Object.keys(declared), {
      getPropertyValue: (property: string) => declared[property] ?? "",
      getPropertyPriority: () => "",
    });

  it("#3362: takes a background's color from its last layer and its gradients apart, inline too", () => {
    const written = {
      background: "linear-gradient(var(--diff-add), var(--diff-add)), var(--bg-bubble)",
    };
    expect(declaredIn(style(written), "background-color")?.value).toBe("var(--bg-bubble)");
    expect(declaredIn(style(written), "background-image")?.value).toBe(
      "linear-gradient(var(--diff-add), var(--diff-add))",
    );
    expect(declaredIn(style({ background: 'url("a.png") center' }), "background-image")).toBeNull();
    expect(declaredIn(style({ background: "inherit" }), "background-color")?.value).toBe("inherit");
    expect(partOf("border", "border-top-color", "0")).toBe("currentcolor");
  });

  it("#3362: records a pseudo-element's rule under its part, counted as specific as written", () => {
    const record = recordOf([
      {
        selector: ".input::placeholder, .dot:before",
        declarations: [{ property: "color", value: "var(--text-faint)" }],
      },
    ]);
    expect(
      record.byProperty
        .get("color")!
        .map(({ selector, pseudo, key, specificity }) => [selector, pseudo, key, specificity]),
    ).toEqual([
      [".input", "placeholder", ".input", [0, 1, 1]],
      [".dot", "before", ".dot", [0, 1, 1]],
    ]);
    expect(pseudoOf(".a:hover")).toBeNull();
    expect(pseudoOf(".a > ::selection")).toEqual({ host: ".a > *", pseudo: "selection" });
    expect(pseudoOf(".a ::after")).toEqual({ host: ".a *", pseudo: "after" });
    expect(pseudoOf("::selection")).toEqual({ host: "*", pseudo: "selection" });
  });
});

describe("#3362: container queries", () => {
  it.each([
    ["(max-width: 687px)", { width: 390, height: 800 }, true],
    ["(max-width:519px)", { width: 520, height: 800 }, false],
    ["(width < 333px)", { width: 333, height: 800 }, false],
    ["(width <= 470px)", { width: 470, height: 800 }, true],
    ["(min-width: 560px) and (max-width: 720px)", { width: 600, height: 800 }, true],
    ["(min-width: 560px) and (max-aspect-ratio: 3/2)", { width: 1600, height: 800 }, false],
    ["(max-aspect-ratio: 7/5) or (min-aspect-ratio: 9/5)", { width: 2000, height: 1000 }, true],
    ["not (max-width: 400px)", { width: 390, height: 800 }, false],
    ["scroll-state(stuck: bottom)", { width: 390, height: 800 }, false],
    ["(max-width: 20em)", { width: 100, height: 800 }, false],
  ])("#3362: %s at %j holds: %s", (query, size, holds) => {
    expect(containerQueryHolds(query, size)).toBe(holds);
  });
});

describe("#3362: a color that draws nothing", () => {
  it.each([
    ["rgb(255, 0, 0)", false],
    ["rgb(255 0 0)", false],
    ["hsl(0, 0%, 0%)", false],
    ["rgba(255, 0, 0, 0.5)", false],
    ["rgb(255 0 0 / 0.5)", false],
    ["oklch(0.5 0.1 0)", false],
    ["rgba(255, 0, 0, 0)", true],
    ["rgb(255 0 0 / 0)", true],
    ["rgb(0 0 0 / 0%)", true],
    ["color(srgb 1 0 0 / 0)", true],
    ["transparent", true],
    ["#ff000000", true],
    ["#ff0000", false],
  ])("#3362: %s draws nothing: %s", (value, nothing) => {
    expect(seeThrough(value)).toBe(nothing);
  });
});
