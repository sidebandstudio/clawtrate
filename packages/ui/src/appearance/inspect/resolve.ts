// Which theme color paints a part, read from the record (record.ts) the way the cascade applies
// it, never from a computed color. Pure: it sees the page only through an element adapter, so the
// unit tests run it on fake elements and elements.ts runs it on the DOM.
//
// - The winner of a property is the highest by (!important, inline style, specificity, source
//   order): an important rule beats inline style, and important inline style beats everything.
// - `color`, `fill`, `stroke` and `caret-color` inherit; `inherit`, `unset` and `currentColor`
//   go up the same way. A background doesn't inherit: `fillBehind` names the nearest painted one.
// - A custom property is followed where it applies (the winning declaration on the part or its
//   nearest ancestor that declares one) until it reaches one of the theme's colors as the root
//   sets it, or a literal: a fixed color. A theme color redeclared lower down (the computer view's
//   own dark colors) is followed like any other alias.
// - A theme color nothing declares, as a code color is while a theme borrows another for it, is
//   still its own row: a `var()` of it names it first, then the colors its fallback draws with.
// - A value invalid where it is used (a `var()` with nothing to take and no fallback, or a cycle)
//   is `unset`, as CSS makes it: an inherited property takes its parent's color.
// - The colors a value draws with are every theme color or fixed color it names with a share above
//   zero: each side of a `color-mix()` whose percentage isn't 0, each `var()` that is taken (its
//   fallback only when it is), through aliases. `paintOf` names the first; `paintsOf` lists all.
// - The uses of a theme color are the shown parts it is drawn on, found from the record's selectors
//   and the parts with an inline style rather than by walking the page. Text is counted by its
//   block of text, and an icon on its own, so a color set once on a large container is not one use
//   the size of the app. A side, outline or decoration the part doesn't draw is no use, nor is a
//   theme color that is transparent now. A pseudo-element (`::before`, `::placeholder`) is its
//   part's, while the page shows it.
//
// Limits: a pseudo-element's own custom properties are read from its part; `::selection`,
// `::backdrop`, `::highlight()` and the browser's own pseudo-elements (`::-webkit-*`) aren't
// counted; a share given by `calc()` or a `var()` is taken to be above zero.

import { PAINT_TOKENS } from "../paint-tokens.ts";
import {
  COLOR_PROPERTIES,
  compareSpecificity,
  INHERITED,
  NAMED_COLORS,
  PSEUDO_PARTS,
  splitTop,
  type ColorProperty,
  type ContainerCondition,
  type Declaration,
  type StyleRecord,
} from "./record.ts";

/** The theme's colors: the table's tokens. */
const THEME: ReadonlySet<string> = new Set(PAINT_TOKENS.map((each) => each.token));

export type Paint =
  /** One of the theme's colors, through the aliases in `via` (outermost first). */
  | { kind: "token"; token: string; via: readonly string[] }
  /** A color no theme sets: a literal, or a token outside the table. */
  | { kind: "fixed"; value: string }
  /** Nothing the app's stylesheets paint: transparent, none, or not declared. */
  | { kind: "none" };

const NOTHING: Paint = { kind: "none" };

/** A value with nothing to take where it is used: CSS treats the declaration as `unset`. */
const INVALID = Symbol("invalid");
type Drawn = Paint[] | typeof INVALID;

/** What the resolver asks of a page. */
export interface Elements<E> {
  matches(element: E, selector: string): boolean;
  /** The parent element; null at the root. */
  parent(element: E): E | null;
  /** The element's inline style for a color longhand or custom property; null for none. */
  inline(element: E, property: string): { value: string; important: boolean } | null;
  /** Whether a container query holds for the element. Taken not to hold when absent. */
  holds?(element: E, container: ContainerCondition): boolean;
  /**
   * The keys a rule can match the element by (record.ts keyOf): `#id`, each `.class`, its type.
   * Without them every rule is tried.
   */
  keys?(element: E): Iterable<string>;
}

/** A box on screen, in CSS pixels from the viewport's top left. */
export type Box = { x: number; y: number; width: number; height: number };

/** What finding a color's uses asks of a page, as well. */
export interface ShownElements<E> extends Elements<E> {
  /** The elements a selector matches. */
  select(selector: string): Iterable<E>;
  /**
   * The parts an inherited color shows on inside an element: each element that holds text of its
   * own, and each icon. An icon's own drawing is one part.
   */
  marks(element: E): Iterable<E>;
  /** The block a part's text belongs to, where its uses are counted: itself when absent. */
  blockOf?(element: E): E;
  /**
   * The element's box as shown, or null when it isn't: no size, hidden, transparent, or clipped
   * away by a scrolled pane or the window. `hug` asks for the box of its own text, shown, rather
   * than its block, so a ring around a line of text is as wide as the text.
   */
  box(element: E, hug: boolean, pseudo?: string): Box | null;
  /** The elements with an inline style, which no stylesheet selector finds. */
  styled?(): Iterable<E>;
  /** The custom properties an element's inline style declares, which aliases may pass through. */
  customs?(element: E): Iterable<string>;
  /** Whether a side, outline, shadow or decoration is drawn at all (a width, a style); true when absent. */
  drawn?(element: E, property: ColorProperty): boolean;
  /** Whether the part shows its pseudo-element now (content, an empty field); false when absent. */
  showsPseudo?(element: E, pseudo: string): boolean;
  /** Whether a theme color is drawn at all now: false when it is transparent. True when absent. */
  visible?(token: string): boolean;
  /** Called as a scan begins: what was measured for an earlier one is measured again. */
  scan?(): void;
}

/** One shown part painted with a color, and with which of its properties. */
export type Use<E> = { element: E; properties: ColorProperty[]; box: Box };

type Won = Pick<Declaration, "value" | "important" | "specificity" | "order"> & { inline: boolean };
type Rule = Declaration & { inline: false };

/** Above zero when `a` wins over `b` in the cascade. */
const compare = (a: Won, b: Won) =>
  Number(a.important) - Number(b.important) ||
  Number(a.inline) - Number(b.inline) ||
  compareSpecificity(a.specificity, b.specificity) ||
  a.order - b.order;

/**
 * The `var()`s a value names, in order, each with its fallback. One inside another's fallback is
 * the fallback's, read only when the fallback is.
 */
export function varsIn(value: string): { name: string; fallback: string | null }[] {
  const found: { name: string; fallback: string | null }[] = [];
  const pattern = /(?<![\w-])var\(\s*(--[\w-]+)\s*/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) {
    let at = match.index + match[0].length;
    let fallback: string | null = null;
    if (value[at] === ",") {
      let depth = 1;
      const start = at + 1;
      for (; at < value.length && depth > 0; at += 1) {
        if (value[at] === "(") depth += 1;
        else if (value[at] === ")") depth -= 1;
      }
      fallback = value.slice(start, at - 1).trim();
    }
    found.push({ name: match[1]!, fallback });
    pattern.lastIndex = Math.max(pattern.lastIndex, at);
  }
  return found;
}

/** Every custom property a value names, in fallbacks and functions too. */
export function namesIn(value: string): string[] {
  return [...value.matchAll(/(?<![\w-])var\(\s*(--[\w-]+)/gi)].map((match) => match[1]!);
}

/** The text inside the brackets that open at `open`, and where they close. */
function bracketed(value: string, open: number): { inner: string; end: number } {
  let depth = 0;
  let at = open;
  for (; at < value.length; at += 1) {
    if (value[at] === "(") depth += 1;
    else if (value[at] === ")" && --depth === 0) break;
  }
  return { inner: value.slice(open + 1, at), end: at + 1 };
}

/**
 * The two colors of a `color-mix()`'s arguments, each with whether its share is above zero, as CSS
 * Color 5 normalizes them: one percentage left out is the rest of 100%, both left out are half each.
 * Null for an argument list that isn't a mix of two.
 */
export function mixOf(inner: string): { color: string; shown: boolean }[] | null {
  const parts = splitTop(inner);
  if (parts.length !== 3 || !/^in\s/i.test(parts[0]!)) return null;
  const sides = parts.slice(1).map((part) => {
    const percent = /(?:^|\s)(-?\d*\.?\d+)%(?=\s|$)/.exec(part);
    return {
      color: percent
        ? (part.slice(0, percent.index) + part.slice(percent.index + percent[0].length)).trim()
        : part,
      percent: percent ? Number(percent[1]) : null,
    };
  });
  const [a, b] = sides as [(typeof sides)[0], (typeof sides)[0]];
  const first = a.percent ?? (b.percent === null ? 50 : 100 - b.percent);
  const second = b.percent ?? 100 - first;
  return [
    { color: a.color, shown: first > 0 },
    { color: b.color, shown: second > 0 },
  ];
}

/** The color properties whose value, with nothing declared, is the part's own `color`. */
const CURRENT_BY_DEFAULT: ReadonlySet<string> = new Set([
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "text-decoration-color",
  "caret-color",
]);

/**
 * A resolver over `record` and `elements`. A new scan can keep the ranked stylesheet rules,
 * but must forget which declarations won on the previous page.
 */
export function resolver<E>(record: StyleRecord, elements: Elements<E>) {
  const won = new Map<E, Map<string, Won | null>>();
  /** Each property's rules by key, all of them under "", strongest first: the first match wins. */
  const ranked = new Map<string, Map<string, Rule[]>>();
  const rulesOf = (property: string) => {
    let byKey = ranked.get(property);
    if (!byKey) {
      ranked.set(property, (byKey = new Map([["", []]])));
      for (const each of record.byProperty.get(property) ?? []) {
        const rule: Rule = { ...each, inline: false };
        byKey.get("")!.push(rule);
        if (!byKey.has(each.key)) byKey.set(each.key, []);
        byKey.get(each.key)!.push(rule);
      }
      for (const list of byKey.values()) list.sort((a, b) => compare(b, a));
    }
    return byKey;
  };

  /**
   * The declaration that wins `property` on `element`, or on its `pseudo`-element; null for none.
   * Inline style is the part's own, never its pseudo-element's.
   */
  function winner(element: E, property: string, pseudo = ""): Won | null {
    let cached = won.get(element);
    if (!cached) won.set(element, (cached = new Map()));
    const slot = pseudo ? `${property}::${pseudo}` : property;
    if (cached.has(slot)) return cached.get(slot)!;
    const inline = pseudo ? null : elements.inline(element, property);
    let best: Won | null = inline
      ? { ...inline, specificity: [0, 0, 0], order: Infinity, inline: true }
      : null;
    const byKey = rulesOf(property);
    const keys = elements.keys?.(element);
    const lists = keys ? [...keys, "*"].map((key) => byKey.get(key) ?? []) : [byKey.get("")!];
    for (const list of lists) {
      for (const each of list) {
        if (best && compare(each, best) <= 0) break;
        if ((each.pseudo ?? "") !== pseudo) continue;
        if (each.containers?.some((condition) => !elements.holds?.(element, condition))) continue;
        if (!elements.matches(element, each.selector)) continue;
        best = each;
        break;
      }
    }
    cached.set(slot, best);
    return best;
  }

  /** What `property` is when nothing declares it on `element` (or its `pseudo`-element). */
  const initial = (element: E, property: string, pseudo = ""): Paint[] =>
    CURRENT_BY_DEFAULT.has(property) ? paintsOf(element, "color", pseudo) : [];

  /** The first theme color of a list, else its first fixed color, else nothing. */
  const first = (paints: readonly Paint[]): Paint =>
    paints.find((each) => each.kind === "token") ?? paints[0] ?? NOTHING;

  /** The color `property` paints `element` (or its `pseudo`-element) with: the first it draws with. */
  function paintOf(element: E, property: string, pseudo = ""): Paint {
    return first(paintsOf(element, property, pseudo));
  }

  /**
   * Every color `property` draws `element` (or its `pseudo`-element) with, each once: none for
   * transparent or nothing declared.
   */
  function paintsOf(element: E, property: string, pseudo = ""): Paint[] {
    if (pseudo) {
      // A pseudo-element's own rule, else what it takes from its part.
      const declared = winner(element, property, pseudo);
      if (declared) return valueOf(element, element, property, declared.value, pseudo);
      return INHERITED.has(property)
        ? paintsOf(element, property)
        : initial(element, property, pseudo);
    }
    for (let at: E | null = element; at; at = elements.parent(at)) {
      const declared = winner(at, property);
      if (declared) return valueOf(at, element, property, declared.value);
      if (!INHERITED.has(property)) return initial(at, property);
    }
    return initial(element, property);
  }

  /**
   * `value`, declared for `property` on `at`, as it draws `use`: the part it was declared on, or a
   * part below it that inherits it. A `currentColor` inherited into `fill` or `stroke` is the
   * color of the part it draws.
   */
  function valueOf(at: E, use: E, property: string, value: string, pseudo = ""): Paint[] {
    const word = value.toLowerCase();
    /** What it takes from above: a pseudo-element from its part, a part from its parent. */
    const inherited = () => {
      if (pseudo) return paintsOf(at, property);
      const parent = elements.parent(at);
      return parent ? paintsOf(parent, property) : initial(at, property);
    };
    if (word === "inherit" || ((word === "unset" || word === "revert") && INHERITED.has(property)))
      return inherited();
    if (word === "initial" || word === "unset" || word === "revert")
      return initial(at, property, pseudo);
    const drawn = read(at, use, property, value, [], new Set(), pseudo);
    if (drawn !== INVALID) return unique(drawn);
    return INHERITED.has(property) ? inherited() : initial(at, property, pseudo);
  }

  /** A list with each theme color or fixed color once. */
  const unique = (paints: readonly Paint[]): Paint[] => {
    const seen = new Set<string>();
    return paints.filter((each) => {
      const key =
        each.kind === "token" ? each.token : each.kind === "fixed" ? `#${each.value}` : "";
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  /**
   * The colors a value draws with as it applies on `use`, its custom properties followed from `at`,
   * where the value was declared. `currentColor` is the color of the part it is used on.
   */
  function read(
    at: E,
    use: E,
    property: string,
    value: string,
    via: readonly string[],
    seen: ReadonlySet<string>,
    pseudo = "",
  ): Drawn {
    const found: Paint[] = [];
    let literal = false;
    let cursor = 0;
    while (cursor < value.length) {
      const rest = value.slice(cursor);
      const call = /^([\w-]+)\(/.exec(rest);
      if (call) {
        const name = call[1]!.toLowerCase();
        const { inner, end } = bracketed(value, cursor + call[1]!.length);
        cursor = end;
        if (name === "var") {
          const [ref] = varsIn(`var(${inner})`);
          if (!ref) continue;
          const taken = follow(at, use, property, ref.name, ref.fallback, via, seen, pseudo);
          if (taken !== INVALID) found.push(...taken);
          else if (ref.fallback !== null) {
            const fallback = read(at, use, property, ref.fallback, via, seen, pseudo);
            if (fallback === INVALID) return INVALID;
            found.push(...fallback);
          } else return INVALID;
        } else if (name === "color-mix") {
          const mix = mixOf(inner);
          for (const side of mix ?? [{ color: inner, shown: true }]) {
            if (!side.shown) continue;
            const drawn = read(at, use, property, side.color, via, seen, pseudo);
            if (drawn === INVALID) return INVALID;
            found.push(...drawn);
          }
        } else if (name === "url") {
          continue;
        } else {
          // A color function, a gradient or anything else: what it names inside, and itself when
          // it is a color of its own.
          const drawn = read(at, use, property, inner, via, seen, pseudo);
          if (drawn === INVALID) return INVALID;
          if (/^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)$/.test(name) && drawn.length === 0)
            found.push({ kind: "fixed", value: `${call[1]}(${inner})` });
          else found.push(...drawn);
        }
        continue;
      }
      const word = /^[\w#.%-]+/.exec(rest)?.[0];
      if (!word) {
        cursor += 1;
        continue;
      }
      cursor += word.length;
      const lower = word.toLowerCase();
      if (lower === "currentcolor") {
        if (property !== "color") found.push(...paintsOf(use, "color", pseudo));
        else if (pseudo) found.push(...paintsOf(use, "color"));
        else {
          const parent = elements.parent(at);
          if (parent) found.push(...paintsOf(parent, "color"));
        }
      } else if (/^#[0-9a-f]{3,8}$/i.test(word)) {
        if (!/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(word))
          found.push({ kind: "fixed", value: word });
        literal = true;
      } else if (NAMED_COLORS.has(lower)) {
        found.push({ kind: "fixed", value: word });
        literal = true;
      }
    }
    // A value of literals alone keeps its whole text, as the fixed color it is.
    if (
      literal &&
      found.length > 0 &&
      found.every((each) => each.kind === "fixed") &&
      !/var\(/i.test(value)
    )
      return [{ kind: "fixed", value: value.trim() }];
    return found;
  }

  /**
   * The custom property `name` as it is at `at`, followed to the colors it draws with. `fallback`
   * is what its `var()` falls back to.
   */
  function follow(
    at: E,
    use: E,
    property: string,
    name: string,
    fallback: string | null,
    via: readonly string[],
    seen: ReadonlySet<string>,
    pseudo: string,
  ): Drawn {
    if (seen.has(name)) return INVALID; // a cycle makes every property in it invalid
    const next = new Set(seen).add(name);
    for (let from: E | null = at; from; from = elements.parent(from)) {
      const declared = winner(from, name);
      if (!declared) continue;
      if (THEME.has(name) && elements.parent(from) === null)
        return [{ kind: "token", token: name, via }];
      const word = declared.value.toLowerCase();
      if (word === "inherit" || word === "unset") continue;
      if (word === "initial" || declared.value === "") return INVALID;
      return read(from, use, property, declared.value, [...via, name], next, pseudo);
    }
    if (!THEME.has(name)) return INVALID;
    const own: Paint = { kind: "token", token: name, via };
    if (fallback === null) return [own];
    const borrowed = read(at, use, property, fallback, via, seen, pseudo);
    return borrowed === INVALID ? INVALID : [own, ...borrowed];
  }

  /** The fill a part shows: its own background, or the nearest painted ancestor's, and whose. */
  function fillBehind(element: E): { paint: Paint; at: E } | null {
    for (let at: E | null = element; at; at = elements.parent(at)) {
      const paint = paintOf(at, "background-color");
      if (paint.kind !== "none") return { paint, at };
    }
    return null;
  }

  return { winner, paintOf, paintsOf, fillBehind, clearWinners: () => won.clear() };
}

/**
 * The custom properties that lead to `token` somewhere: those whose value names it, in a fallback
 * too, or names one that does, in the stylesheets or in an inline style (`inline`). Where each
 * applies is settled per part by the resolver.
 */
export function aliasesOf(
  record: StyleRecord,
  token: string | ReadonlySet<string>,
  inline: Iterable<{ property: string; value: string }> = [],
): Set<string> {
  const names = new Set(typeof token === "string" ? [token] : token);
  const customs: [string, readonly { value: string }[]][] = [
    ...[...record.byProperty.entries()].filter(([property]) => property.startsWith("--")),
    ...[...inline].map(({ property, value }): [string, { value: string }[]] => [
      property,
      [{ value }],
    ]),
  ];
  for (let grew = true; grew;) {
    grew = false;
    for (const [property, declarations] of customs) {
      if (names.has(property)) continue;
      if (declarations.some(({ value }) => namesIn(value).some((name) => names.has(name)))) {
        names.add(property);
        grew = true;
      }
    }
  }
  return names;
}

/** The smallest box holding both. */
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

/**
 * Every shown part `token` is drawn on, by any of its color properties. A part counts once,
 * whichever properties draw it; its box is its block when it is filled, outlined or shadowed with
 * the color, and the box of its text drawn in the color when only its text or icon is.
 */
export function usesOf<E>(
  record: StyleRecord,
  elements: ShownElements<E>,
  token: string | ReadonlySet<string>,
): Use<E>[] {
  elements.scan?.();
  // Scan a family in one pass. Two colors on the same part still give it only one ring.
  const tokens = new Set(typeof token === "string" ? [token] : token);
  for (const name of tokens) if (elements.visible?.(name) === false) tokens.delete(name);
  if (!tokens.size) return [];
  const resolve = resolver(record, elements);
  // An inline `--swatch: var(--accent)` makes a rule's `var(--swatch)` lead to the accent.
  const inline: { property: string; value: string }[] = [];
  for (const element of elements.styled?.() ?? [])
    for (const property of elements.customs?.(element) ?? []) {
      const declared = elements.inline(element, property);
      if (declared) inline.push({ property, value: declared.value });
    }
  const names = aliasesOf(record, tokens, inline);
  const uses = new Map<E, Use<E>>();
  const tried = new Set<string>();
  const draws = (element: E, property: string, pseudo = "") =>
    resolve
      .paintsOf(element, property, pseudo)
      .some((paint) => paint.kind === "token" && tokens.has(paint.token));
  /** Parts whose box so far is their text's: a fill found later widens it to the block. */
  const hugged = new Set<E>();
  const add = (element: E, property: ColorProperty, box: Box | null, hug: boolean) => {
    if (!box) return;
    const use = uses.get(element);
    if (!use) {
      uses.set(element, { element, properties: [property], box });
      if (hug) hugged.add(element);
      return;
    }
    if (!use.properties.includes(property)) use.properties.push(property);
    if (!hugged.has(element)) return;
    if (hug) use.box = union(use.box, box);
    else {
      hugged.delete(element);
      use.box = box;
    }
  };
  const visit = (element: E, property: ColorProperty, pseudo: string) => {
    if (pseudo) {
      if (!PSEUDO_PARTS.has(pseudo) || !elements.showsPseudo?.(element, pseudo)) return;
      if (draws(element, property, pseudo))
        add(element, property, elements.box(element, false, pseudo), pseudo === "marker");
      return;
    }
    if (!draws(element, property)) return;
    if (!INHERITED.has(property)) {
      if (elements.drawn?.(element, property) === false) return;
      add(element, property, elements.box(element, false), false);
      return;
    }
    for (const mark of elements.marks(element)) {
      if (!draws(mark, property) || elements.drawn?.(mark, property) === false) continue;
      add(elements.blockOf?.(mark) ?? mark, property, elements.box(mark, true), true);
    }
  };
  const leads = (value: string) =>
    namesIn(value).some((name) => names.has(name)) || /currentcolor|inherit/i.test(value);
  for (const property of COLOR_PROPERTIES) {
    for (const declaration of record.byProperty.get(property) ?? []) {
      if (!leads(declaration.value)) continue;
      const pseudo = declaration.pseudo ?? "";
      const key = `${property} ${declaration.selector}::${pseudo}`;
      if (tried.has(key)) continue;
      tried.add(key);
      for (const element of elements.select(declaration.selector)) visit(element, property, pseudo);
    }
  }
  // Parts painted by their own inline style, which no selector finds.
  for (const element of elements.styled?.() ?? [])
    for (const property of COLOR_PROPERTIES) {
      const inline = elements.inline(element, property);
      if (inline && leads(inline.value)) visit(element, property, "");
    }
  return [...uses.values()];
}
