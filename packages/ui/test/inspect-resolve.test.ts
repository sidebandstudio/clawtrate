// Which theme color paints a part (appearance/inspect/resolve.ts), on fake elements: each says
// which selectors it matches, so the cascade is the resolver's alone to get right.
import { describe, expect, it } from "vitest";
import { recordOf, type RuleSource } from "../src/appearance/inspect/record.ts";
import { CODE_BORROWS } from "../src/appearance/paint-tokens.ts";
import {
  resolver,
  usesOf,
  type Box,
  type ShownElements,
} from "../src/appearance/inspect/resolve.ts";

type Part = {
  name: string;
  parent: Part | null;
  children: Part[];
  matches: Set<string>;
  inline: Record<string, string>;
  /** Has text of its own, as a block. */
  text?: boolean;
  /** An icon: one part, drawn in its color. */
  icon?: boolean;
  /** Its block; null when it isn't shown (hidden, transparent, no size or clipped away). */
  box?: Box | null;
  /** Its text's box. */
  textBox?: Box;
  /** Its id, classes and type, for the rule index. */
  keys?: string[];
  /** The pseudo-elements it shows now. */
  pseudo?: string[];
  /** The color properties it doesn't draw (a side of no width). */
  undrawn?: string[];
  /** The block its text belongs to; itself when absent. */
  block?: Part;
};
type Spec = Partial<
  Pick<Part, "inline" | "text" | "icon" | "box" | "textBox" | "keys" | "pseudo" | "undrawn">
> & {
  matches?: string[];
};

const BLOCK: Box = { x: 0, y: 0, width: 400, height: 20 };

function part(name: string, spec: Spec = {}, ...children: Part[]): Part {
  const made: Part = {
    name,
    parent: null,
    children,
    matches: new Set(spec.matches),
    inline: spec.inline ?? {},
    ...(spec.text ? { text: true } : {}),
    ...(spec.icon ? { icon: true } : {}),
    ...(spec.box !== undefined ? { box: spec.box } : {}),
    ...(spec.textBox ? { textBox: spec.textBox } : {}),
    ...(spec.keys ? { keys: spec.keys } : {}),
    ...(spec.pseudo ? { pseudo: spec.pseudo } : {}),
    ...(spec.undrawn ? { undrawn: spec.undrawn } : {}),
  };
  for (const child of children) child.parent = made;
  return made;
}

const within = (root: Part): Part[] => [root, ...root.children.flatMap(within)];

function page(
  root: Part,
  holds: (part: Part, query: string) => boolean = () => false,
  indexed = false,
  hidden: ReadonlySet<string> = new Set(),
) {
  const all = within(root);
  const elements: ShownElements<Part> = {
    ...(indexed ? { keys: (element: Part) => element.keys ?? [] } : {}),
    matches: (element, selector) => element.matches.has(selector),
    parent: (element) => element.parent,
    inline(element, property) {
      const value = element.inline[property];
      if (value === undefined) return null;
      return {
        value: value.replace(/\s*!important$/, ""),
        important: value.endsWith("!important"),
      };
    },
    holds: (element, { query }) => holds(element, query),
    select: (selector) => all.filter((each) => each.matches.has(selector)),
    marks(element) {
      if (element.icon) return [element];
      const found: Part[] = [];
      const walk = (at: Part) => {
        if (at.icon || at.text) found.push(at);
        if (!at.icon) at.children.forEach(walk);
      };
      walk(element);
      return found;
    },
    box: (element, hug) =>
      element.box === null
        ? null
        : hug
          ? (element.textBox ?? element.box ?? BLOCK)
          : (element.box ?? BLOCK),
    blockOf: (element) => element.block ?? element,
    styled: () => all.filter((each) => Object.keys(each.inline).length > 0),
    customs: (element) => Object.keys(element.inline).filter((name) => name.startsWith("--")),
    drawn: (element, property) => !element.undrawn?.includes(property),
    showsPseudo: (element, pseudo) => element.pseudo?.includes(pseudo) ?? false,
    visible: (token) => !hidden.has(token),
  };
  return elements;
}

/** A record from rules written as `selector { property: value; … }`. */
function sheet(css: string) {
  const rules: RuleSource[] = [];
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const declarations = [...body!.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].map(
      ([, property, value]) => ({
        property: property!,
        value: value!.replace(/\s*!important\s*$/, ""),
        important: /!important\s*$/.test(value!),
      }),
    );
    rules.push({ selector: selector!.trim(), declarations });
  }
  return recordOf(rules);
}

const token = (name: string, via: string[] = []) => ({ kind: "token", token: name, via });

describe("#3362: the winner", () => {
  it("#3362: ranks :is, :not and :has by their most specific argument, and :where by nothing", () => {
    const record = sheet(`
      :is(#side, .x) .item { color: var(--danger) }
      .rail .item { color: var(--text) }
      :where(.app .rail) .item.on { color: var(--accent) }
      .item:not(.off, #y) { background: var(--bg-hover) }
      .item.on { background: var(--bg-selected) }
      .rail:has(.on, #z) { background: var(--bg-raised) }
      .rail { background: var(--bg-rail) }
    `);
    const item = part("item", {
      matches: [
        ":is(#side, .x) .item",
        ".rail .item",
        ":where(.app .rail) .item.on",
        ".item:not(.off, #y)",
        ".item.on",
      ],
    });
    const rail = part("rail", { matches: [".rail:has(.on, #z)", ".rail"] }, item);
    const resolve = resolver(record, page(part("root", {}, rail)));
    // #side counts as an id: it beats two classes, and :where adds nothing to .item.on.
    expect(resolve.paintOf(item, "color")).toEqual(token("--danger"));
    // :not counts its id; :has counts its id, whatever the rules after them.
    expect(resolve.paintOf(item, "background-color")).toEqual(token("--bg-hover"));
    expect(resolve.paintOf(rail, "background-color")).toEqual(token("--bg-raised"));
  });

  it("#3362: puts !important and inline style where the cascade does", () => {
    const record = sheet(`
      .a { color: var(--text) !important }
      .a { background: var(--bg) }
      .b { background: var(--bg) !important }
      .c { color: var(--text) }
      .c { color: var(--text-muted) }
    `);
    const important = part("a", {
      matches: [".a"],
      inline: { color: "var(--accent)", "background-color": "var(--accent)" },
    });
    const both = part("b", {
      matches: [".b"],
      inline: { "background-color": "var(--accent) !important" },
    });
    const later = part("c", { matches: [".c"] });
    const resolve = resolver(record, page(part("root", {}, important, both, later)));
    expect(resolve.paintOf(important, "color")).toEqual(token("--text"));
    expect(resolve.paintOf(important, "background-color")).toEqual(token("--accent"));
    expect(resolve.paintOf(both, "background-color")).toEqual(token("--accent"));
    expect(resolve.paintOf(later, "color")).toEqual(token("--text-muted"));
    expect(resolve.winner(later, "color")).toMatchObject({
      value: "var(--text-muted)",
      inline: false,
    });
  });

  it("#3362: tries a part only on the rules under its own keys, with the same winner", () => {
    const record = sheet(`
      #side .item { color: var(--danger) }
      .rail .item { color: var(--text) }
      li { color: var(--accent) }
      .on { color: var(--warn) }
      * { color: var(--text-muted) }
    `);
    const all = ["#side .item", ".rail .item", "li", ".on", "*"];
    const item = part("item", { matches: all, keys: [".item", "li"] });
    const bare = part("bare", { matches: ["li", ".on", "*"], keys: ["li"] });
    const root = part("root", {}, item, bare);
    expect(resolver(record, page(root, undefined, true)).paintOf(item, "color")).toEqual(
      token("--danger"),
    );
    expect(resolver(record, page(root)).paintOf(item, "color")).toEqual(token("--danger"));
    // Without .on among its keys, the .on rule is never tried, whatever it would say.
    expect(resolver(record, page(root, undefined, true)).paintOf(bare, "color")).toEqual(
      token("--accent"),
    );
    expect(resolver(record, page(root)).paintOf(bare, "color")).toEqual(token("--warn"));
  });

  it("#3362: leaves out a container query that doesn't hold", () => {
    const record = recordOf([
      { selector: ".a", declarations: [{ property: "color", value: "var(--text)" }] },
      {
        selector: ".a",
        declarations: [{ property: "color", value: "var(--text-muted)" }],
        containers: [{ name: "app", query: "(max-width: 687px)" }],
      },
    ]);
    const a = part("a", { matches: [".a"] });
    const root = part("root", {}, a);
    expect(resolver(record, page(root)).paintOf(a, "color")).toEqual(token("--text"));
    expect(
      resolver(
        record,
        page(root, () => true),
      ).paintOf(a, "color"),
    ).toEqual(token("--text-muted"));
  });
});

describe("#3362: inheritance", () => {
  const record = sheet(`
    .app { color: var(--text) }
    .card { background: var(--bg-raised); color: var(--text-muted) }
    .card .title { color: inherit; background: inherit }
    .card .line { border-top: 1px solid currentColor }
    .card .icon { color: currentColor; fill: currentColor }
    .bare { background: transparent }
  `);
  const title = part("title", { matches: [".card .title"] });
  const line = part("line", { matches: [".card .line"] });
  const icon = part("icon", { matches: [".card .icon"] });
  const plain = part("plain");
  const bare = part("bare", { matches: [".bare"] });
  const card = part("card", { matches: [".card"] }, title, line, icon, plain, bare);
  const app = part("app", { matches: [".app"] }, card);
  const resolve = resolver(record, page(part("root", {}, app)));

  it("#3362: takes color from the nearest ancestor that declares it, and never a background", () => {
    expect(resolve.paintOf(plain, "color")).toEqual(token("--text-muted"));
    expect(resolve.paintOf(card, "color")).toEqual(token("--text-muted"));
    expect(resolve.paintOf(app, "color")).toEqual(token("--text"));
    expect(resolve.paintOf(plain, "background-color")).toEqual({ kind: "none" });
  });

  it("#3362: follows inherit and currentColor up the same way", () => {
    expect(resolve.paintOf(title, "color")).toEqual(token("--text-muted"));
    expect(resolve.paintOf(title, "background-color")).toEqual(token("--bg-raised"));
    expect(resolve.paintOf(line, "border-top-color")).toEqual(token("--text-muted"));
    expect(resolve.paintOf(icon, "color")).toEqual(token("--text-muted"));
    expect(resolve.paintOf(icon, "fill")).toEqual(token("--text-muted"));
    // A border with no color of its own is drawn in the part's color.
    expect(resolve.paintOf(plain, "border-left-color")).toEqual(token("--text-muted"));
  });

  it("#3362: names the nearest painted ancestor's fill for a part with none", () => {
    expect(resolve.fillBehind(plain)).toEqual({ paint: token("--bg-raised"), at: card });
    expect(resolve.fillBehind(bare)).toEqual({ paint: token("--bg-raised"), at: card });
    expect(resolve.fillBehind(app)).toBeNull();
  });
});

describe("#3362: aliases", () => {
  const record = sheet(`
    :root { --text: #f4f4f5; --accent-line: #3d8bff; --bubble-user: #3d8bff }
    .field { --ring: var(--accent-line) }
    .field.bad { --ring: var(--danger) }
    .field input { outline-color: var(--ring); box-shadow: 0 0 0 1px var(--ring) }
    .glyph { --glyph-ink: var(--ring); color: var(--glyph-ink) }
    .badge { --badge: #ffffff; color: var(--badge) }
    .computer { --text: #f3f3f2 }
    .computer p { color: var(--text) }
    .inverse { --bubble-user: var(--bg-inverse) }
    .bubble { background: var(--bubble-user) }
    .missing { color: var(--nowhere, var(--accent)); background: var(--nowhere) }
    .loop { --a: var(--b); --b: var(--a); color: var(--a) }
    .mix { background: color-mix(in srgb, var(--accent) 15%, var(--bg-rail)) }
  `);
  const input = part("input", { matches: [".field input"] });
  const badInput = part("input", { matches: [".field input"] });
  const glyph = part("glyph", { matches: [".glyph"] });
  const field = part("field", { matches: [".field"] }, input, glyph);
  const bad = part("bad", { matches: [".field", ".field.bad"] }, badInput);
  const badge = part("badge", { matches: [".badge"] });
  const computerText = part("p", { matches: [".computer p"] });
  const computer = part("computer", { matches: [".computer"] }, computerText);
  const bubble = part("bubble", { matches: [".bubble"] });
  const inverseBubble = part("bubble", { matches: [".bubble"] });
  const inverse = part("inverse", { matches: [".inverse"] }, inverseBubble);
  const missing = part("missing", { matches: [".missing"] });
  const loop = part("loop", { matches: [".loop"] });
  const mix = part("mix", { matches: [".mix"] });
  const root = part(
    "root",
    { matches: [":root"] },
    field,
    bad,
    badge,
    computer,
    bubble,
    inverse,
    missing,
    loop,
    mix,
  );
  const resolve = resolver(record, page(root));

  it("#3362: follows a chain where it applies, both ways", () => {
    expect(resolve.paintOf(input, "outline-color")).toEqual(token("--accent-line", ["--ring"]));
    expect(resolve.paintOf(input, "box-shadow")).toEqual(token("--accent-line", ["--ring"]));
    expect(resolve.paintOf(badInput, "outline-color")).toEqual(token("--danger", ["--ring"]));
    expect(resolve.paintOf(glyph, "color")).toEqual(
      token("--accent-line", ["--glyph-ink", "--ring"]),
    );
  });

  it("#3362: ends an alias to a literal, or a theme color redeclared below the root, as a fixed color", () => {
    expect(resolve.paintOf(badge, "color")).toEqual({ kind: "fixed", value: "#ffffff" });
    expect(resolve.paintOf(computerText, "color")).toEqual({ kind: "fixed", value: "#f3f3f2" });
  });

  it("#3362: takes a theme color as the root sets it, and follows one redeclared as another", () => {
    expect(resolve.paintOf(bubble, "background-color")).toEqual(token("--bubble-user"));
    expect(resolve.paintOf(inverseBubble, "background-color")).toEqual(
      token("--bg-inverse", ["--bubble-user"]),
    );
  });

  it("#3362: uses a fallback for a property declared nowhere, and nothing for a cycle", () => {
    expect(resolve.paintOf(missing, "color")).toEqual(token("--accent"));
    expect(resolve.paintOf(missing, "background-color")).toEqual({ kind: "none" });
    expect(resolve.paintOf(loop, "color")).toEqual({ kind: "none" });
    expect(resolve.paintOf(mix, "background-color")).toEqual(token("--accent"));
  });
});

it("#3457: the marker uses its own bounds and disappears when clipped", () => {
  const record = sheet(".item::marker { color: var(--text-faint) }");
  const item = part("item", { matches: [".item"], pseudo: ["marker"], text: true });
  const elements = page(part("root", {}, item));
  const marker = { x: 1, y: 4, width: 16, height: 20 };
  const visible = (box: typeof marker | null) =>
    usesOf(
      record,
      {
        ...elements,
        box: (element, hug, pseudo) => (pseudo === "marker" ? box : elements.box(element, hug)),
      },
      "--text-faint",
    );
  expect(visible(marker).map((use) => use.box)).toEqual([marker]);
  expect(visible(null)).toEqual([]);
});

it("#3457: a color family counts a filled and labeled part once, ignoring invisible colors", () => {
  const record = sheet(
    ".label { color: var(--text); background: var(--fill) } .app { --fill: var(--accent) }",
  );
  const label = part("label", {
    matches: [".label"],
    text: true,
    textBox: { x: 2, y: 0, width: 22, height: 18 },
  });
  const elements = page(part("root", {}, part("app", { matches: [".app"] }, label)));
  const colors = new Set(["--accent", "--text"]);
  const both = usesOf(record, elements, colors);
  expect(both).toHaveLength(1);
  expect(both[0]!.box).toEqual(BLOCK);
  expect(both[0]!.properties).toEqual(["color", "background-color"]);
  expect(
    usesOf(record, { ...elements, visible: (name) => name !== "--accent" }, colors)[0]!.properties,
  ).toEqual(["color"]);
});

describe("#3362: uses", () => {
  const record = sheet(`
    .app { color: var(--text) }
    .context { color: var(--text-muted) }
    .send { background: var(--accent); color: var(--accent-on) }
    .link { color: var(--accent) }
    .chip { border: 1px solid var(--accent) }
    .chip-label { color: var(--accent) }
  `);
  const hug = { x: 10, y: 0, width: 120, height: 18 };
  const item = part("item", { text: true, textBox: hug });
  const nested = part("nested", { text: true });
  const group = part("group", {}, nested, part("empty"));
  const context = part("context", { matches: [".context"], text: true });
  const icon = part("icon", { icon: true, box: { x: 0, y: 0, width: 16, height: 16 } });
  const hidden = part("hidden", { text: true, box: null });
  const send = part("send", { matches: [".send"] }, part("arrow", { icon: true }));
  const link = part("link", { matches: [".link"], text: true });
  const hiddenLink = part("link", { matches: [".link"], text: true, box: null });
  const chipLabel = part("chip-label", { matches: [".chip-label"], text: true, textBox: hug });
  const chip = part(
    "chip",
    { matches: [".chip"], box: { x: 0, y: 0, width: 160, height: 28 } },
    chipLabel,
  );
  const button = part("button", {}, icon);
  const app = part(
    "app",
    { matches: [".app"] },
    item,
    group,
    context,
    button,
    hidden,
    send,
    link,
    hiddenLink,
    chip,
  );
  const elements = page(part("root", {}, app));
  const named = (token: string) =>
    usesOf(record, elements, token).map(({ element }) => element.name);

  it("#3362: counts text by its block and each icon on its own, never the container that sets it", () => {
    expect(named("--text")).toEqual(["item", "nested", "icon"]);
    expect(named("--text-muted")).toEqual(["context"]);
  });

  it("#3362: gives each use the box the spotlight will ring: the text's for text, the block for a fill", () => {
    const uses = usesOf(record, elements, "--text");
    expect(uses.find(({ element }) => element === item)).toMatchObject({
      properties: ["color"],
      box: hug,
    });
    expect(
      usesOf(record, elements, "--accent").map(({ element, properties, box }) => [
        element.name,
        properties,
        box,
      ]),
    ).toEqual([
      ["link", ["color"], BLOCK],
      ["chip-label", ["color"], hug],
      ["send", ["background-color"], BLOCK],
      [
        "chip",
        ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"],
        { x: 0, y: 0, width: 160, height: 28 },
      ],
    ]);
  });

  it("#3362: leaves out parts that aren't shown or have no size", () => {
    expect(named("--text")).not.toContain("hidden");
    expect(
      usesOf(record, elements, "--accent").filter(({ element }) => element.name === "link"),
    ).toHaveLength(1);
    expect(named("--accent-on")).toEqual(["arrow"]);
  });
});

describe("#3362: the colors that contribute", () => {
  const record = sheet(`
    .app { color: var(--text) }
    .clawtrate-mark { color: color-mix(in srgb, var(--text-faint) 61%, var(--accent)) }
    .fallback { color: var(--missing, var(--accent)) }
    .none { color: color-mix(in srgb, var(--accent) 0%, transparent) }
    .half { background: color-mix(in srgb, var(--accent), transparent) }
    .loud { color: var(--danger) !important }
  `);
  const mark = part("mark", { matches: [".clawtrate-mark"], text: true });
  const fallback = part("fallback", { matches: [".fallback"], text: true });
  const inline = part("inline", { inline: { color: "var(--accent)" }, text: true });
  const beaten = part("beaten", {
    matches: [".loud"],
    inline: { color: "var(--accent)" },
    text: true,
  });
  const none = part("none", { matches: [".none"], text: true });
  const half = part("half", { matches: [".half"] });
  const app = part("app", { matches: [".app"] }, mark, fallback, inline, beaten, none, half);
  const elements = page(part("root", {}, app));
  const named = (token: string) =>
    usesOf(record, elements, token).map(({ element }) => element.name);
  const resolve = resolver(record, elements);

  it("#3362: counts both colors of a mix as uses, as the app's own mark mixes faint text and the accent", () => {
    expect(resolve.paintsOf(mark, "color")).toEqual([token("--text-faint"), token("--accent")]);
    expect(named("--accent")).toContain("mark");
    expect(named("--text-faint")).toEqual(["mark"]);
  });

  it("#3362: counts a color named only in a fallback that is taken", () => {
    expect(resolve.paintOf(fallback, "color")).toEqual(token("--accent"));
    expect(named("--accent")).toContain("fallback");
  });

  it("#3362: counts a part painted by its inline style alone, but not one an important rule overrides", () => {
    expect(named("--accent")).toContain("inline");
    expect(named("--accent")).not.toContain("beaten");
    expect(named("--danger")).toEqual(["beaten"]);
  });

  it("#3362: counts no color mixed at 0%, and still one mixed into transparent at half", () => {
    expect(resolve.paintsOf(none, "color")).toEqual([]);
    expect(named("--accent")).not.toContain("none");
    expect(named("--accent")).toContain("half");
  });

  it("#3362: counts no use of a theme color that is transparent now", () => {
    const shown = page(part("root", {}, app), () => false, false, new Set(["--accent"]));
    expect(usesOf(record, shown, "--accent")).toEqual([]);
    expect(usesOf(record, shown, "--text-faint")).toHaveLength(1);
  });
});

describe("#3362: what review found", () => {
  it("#3362: takes a background's color from its last layer, and counts its gradients as drawn", () => {
    const record = sheet(
      `.line-number { background: linear-gradient(var(--diff-add), var(--diff-add)), var(--bg-bubble) }`,
    );
    const number = part("number", { matches: [".line-number"] });
    const elements = page(part("root", {}, number));
    expect(resolver(record, elements).paintOf(number, "background-color")).toEqual(
      token("--bg-bubble"),
    );
    expect(usesOf(record, elements, "--diff-add")).toEqual([
      expect.objectContaining({ element: number, properties: ["background-image"] }),
    ]);
  });

  it("#3362: draws an inherited currentColor stroke in the color of the part that inherits it", () => {
    const record = sheet(`
      .group { color: var(--text); stroke: currentColor }
      .group .warn { color: var(--danger) }
    `);
    const warn = part("warn", { matches: [".group .warn"] });
    const group = part("group", { matches: [".group"] }, warn);
    const resolve = resolver(record, page(part("root", {}, group)));
    expect(resolve.paintOf(group, "stroke")).toEqual(token("--text"));
    expect(resolve.paintOf(warn, "stroke")).toEqual(token("--danger"));
  });

  it("#3362: takes a value with nothing to take as unset: the parent's color, or a cycle's fallback", () => {
    const record = sheet(`
      .app { color: var(--text) }
      .lost { color: var(--missing) }
      .loop { --a: var(--b); --b: var(--a); color: var(--a, var(--accent)) }
    `);
    const lost = part("lost", { matches: [".lost"] });
    const loop = part("loop", { matches: [".loop"] });
    const resolve = resolver(
      record,
      page(part("root", {}, part("app", { matches: [".app"] }, lost, loop))),
    );
    expect(resolve.paintOf(lost, "color")).toEqual(token("--text"));
    expect(resolve.paintOf(loop, "color")).toEqual(token("--accent"));
  });

  it("#3362: counts a side or outline only where the part draws one", () => {
    // The browser hands over \`border: 0\` as sides in currentColor with no width.
    const record = sheet(`
      .input { border-color: currentColor; border-width: 0; color: var(--text) }
      .chip { border: 1px solid currentColor; color: var(--text) }
    `);
    const input = part("input", {
      matches: [".input"],
      undrawn: [
        "border-top-color",
        "border-right-color",
        "border-bottom-color",
        "border-left-color",
      ],
    });
    const chip = part("chip", { matches: [".chip"] });
    const uses = usesOf(record, page(part("root", {}, input, chip)), "--text");
    expect(uses.map(({ element, properties }) => [element.name, properties])).toEqual([
      [
        "chip",
        ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"],
      ],
    ]);
  });

  it("#3362: counts a pseudo-element as its part's while it is shown, and never as the part's own color", () => {
    const record = sheet(`
      .input { color: var(--text) }
      .input::placeholder { color: var(--text-faint) }
      .dot::before { background: var(--accent) }
    `);
    const empty = part("empty", { matches: [".input"], pseudo: ["placeholder"] });
    const filled = part("filled", { matches: [".input"] });
    const dot = part("dot", { matches: [".dot"], pseudo: ["before"] });
    const bare = part("bare", { matches: [".dot"] });
    const elements = page(part("root", {}, empty, filled, dot, bare));
    expect(usesOf(record, elements, "--text-faint").map(({ element }) => element.name)).toEqual([
      "empty",
    ]);
    expect(usesOf(record, elements, "--accent").map(({ element }) => element.name)).toEqual([
      "dot",
    ]);
    expect(resolver(record, elements).paintOf(empty, "color")).toEqual(token("--text"));
    expect(resolver(record, elements).paintOf(empty, "color", "placeholder")).toEqual(
      token("--text-faint"),
    );
  });

  it("#3362: rings only a block's own text in the color: not hidden text, nor a child in another", () => {
    const record = sheet(`
      .app { color: var(--text) }
      .red { color: var(--danger) }
    `);
    const own = { x: 0, y: 0, width: 80, height: 18 };
    const more = { x: 0, y: 20, width: 60, height: 18 };
    const para = part("para", { text: true, textBox: own });
    const hidden = part("hidden", { text: true, box: null });
    const red = part("red", {
      matches: [".red"],
      text: true,
      textBox: { x: 200, y: 0, width: 300, height: 18 },
    });
    const same = part("same", { text: true, textBox: more });
    for (const each of [hidden, red, same]) {
      each.block = para;
      each.parent = para;
      para.children.push(each);
    }
    const elements = page(part("root", {}, part("app", { matches: [".app"] }, para)));
    const uses = usesOf(record, elements, "--text");
    expect(uses.map(({ element, box }) => [element.name, box])).toEqual([
      ["para", { x: 0, y: 0, width: 80, height: 38 }],
    ]);
  });
});

describe("#3362: a scan", () => {
  it("#3362: measures afresh each time, so a part a resize or a scroll brings in counts", () => {
    const record = sheet(`.app { color: var(--text) }`);
    const line = part("line", { text: true, box: null });
    const elements = page(part("root", {}, part("app", { matches: [".app"] }, line)));
    let scans = 0;
    const counted = { ...elements, scan: () => (scans += 1) };
    expect(usesOf(record, counted, "--text")).toEqual([]);
    line.box = BLOCK;
    expect(usesOf(record, counted, "--text").map(({ element }) => element.name)).toEqual(["line"]);
    expect(scans).toBe(2);
  });
});

describe("#3362: an inline custom property feeding a rule", () => {
  const record = sheet(`
    .swatch { background-color: var(--swatch) }
    .chip-dot { color: var(--dot) }
  `);
  const own = part("own", { matches: [".swatch"], inline: { "--swatch": "var(--accent)" } });
  const dot = part("dot", { matches: [".chip-dot"], text: true });
  const chip = part(
    "chip",
    { inline: { "--dot": "var(--swatch)", "--swatch": "var(--danger)" } },
    dot,
  );
  const plain = part("plain", { matches: [".swatch"] });
  const elements = page(part("root", {}, own, chip, plain));

  it("#3362: counts a part whose rule names a custom property its inline style sets to a theme color", () => {
    expect(resolver(record, elements).paintOf(own, "background-color")).toEqual(
      token("--accent", ["--swatch"]),
    );
    expect(usesOf(record, elements, "--accent").map(({ element }) => element.name)).toEqual([
      "own",
    ]);
  });

  it("#3362: follows an inline chain set on an ancestor to the part that draws it", () => {
    expect(usesOf(record, elements, "--danger").map(({ element }) => element.name)).toEqual([
      "dot",
    ]);
    expect(usesOf(record, elements, "--accent").map(({ element }) => element.name)).not.toContain(
      "plain",
    );
  });
});

describe("#3454: code colors", () => {
  // As app.css and files.css draw code: each group's own color, else the color it borrows.
  const codes = Object.entries(CODE_BORROWS);
  const record = sheet(
    codes
      .map(([code, borrowed], at) => `.code-view .g${at} { color: var(${code}, var(${borrowed})) }`)
      .join("\n"),
  );
  function code(inline: Record<string, string>) {
    const spans = codes.map((_, at) =>
      part(`g${at}`, { matches: [`.code-view .g${at}`], text: true }),
    );
    const view = part("view", { matches: [".code-view"] }, ...spans);
    return { spans, elements: page(part("root", { inline }, view)) };
  }
  const names = (uses: { element: Part }[]) => uses.map(({ element }) => element.name);

  it("#3454: names a code color the theme leaves unset first, then the color it borrows, and counts the code for both", () => {
    const { spans, elements } = code({});
    const resolve = resolver(record, elements);
    for (const [at, [own, borrowed]] of codes.entries()) {
      expect(resolve.paintsOf(spans[at]!, "color")).toEqual([token(own), token(borrowed)]);
      expect(resolve.paintOf(spans[at]!, "color")).toEqual(token(own));
      expect(names(usesOf(record, elements, own))).toEqual([`g${at}`]);
      expect(names(usesOf(record, elements, borrowed))).toEqual([`g${at}`]);
    }
  });

  it("#3454: names only a code color the theme sets, and counts the code for it alone", () => {
    const { spans, elements } = code(Object.fromEntries(codes.map(([own]) => [own, "#7f8c98"])));
    const resolve = resolver(record, elements);
    for (const [at, [own, borrowed]] of codes.entries()) {
      expect(resolve.paintsOf(spans[at]!, "color")).toEqual([token(own)]);
      expect(names(usesOf(record, elements, own))).toEqual([`g${at}`]);
      expect(usesOf(record, elements, borrowed)).toEqual([]);
    }
  });
});
