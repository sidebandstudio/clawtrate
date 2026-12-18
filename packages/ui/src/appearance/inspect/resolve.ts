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
// - The uses of a theme color are the shown parts painted with it, found from the record's
//   selectors rather than by walking the page. Text is counted by its block of text, and an icon on
//   its own, so a color set once on a large container is not one use the size of the app.

import { PAINT_TOKENS } from "../paint-tokens.ts";
import {
  COLOR_PROPERTIES,
  compareSpecificity,
  INHERITED,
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
   * The parts an inherited color shows on inside an element: each block of text (the element
   * itself when its text is its own) and each icon. An icon's own drawing is one part.
   */
  marks(element: E): Iterable<E>;
  /**
   * The element's box as shown, or null when it isn't: no size, hidden, transparent, or clipped
   * away by a scrolled pane or the window. `hug` asks for the box of its text rather than its
   * block, so a ring around a line of text is as wide as the text.
   */
  box(element: E, hug: boolean): Box | null;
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
 * A resolver over `record` and `elements`. It keeps each winner it finds, so make a new one when
 * the page changes.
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

  /** The declaration that wins `property` on `element`; null for none. */
  function winner(element: E, property: string): Won | null {
    let cached = won.get(element);
    if (!cached) won.set(element, (cached = new Map()));
    if (cached.has(property)) return cached.get(property)!;
    const inline = elements.inline(element, property);
    let best: Won | null = inline
      ? { ...inline, specificity: [0, 0, 0], order: Infinity, inline: true }
      : null;
    const byKey = rulesOf(property);
    const keys = elements.keys?.(element);
    const lists = keys ? [...keys, "*"].map((key) => byKey.get(key) ?? []) : [byKey.get("")!];
    for (const list of lists) {
      for (const each of list) {
        if (best && compare(each, best) <= 0) break;
        if (each.containers?.some((condition) => !elements.holds?.(element, condition))) continue;
        if (!elements.matches(element, each.selector)) continue;
        best = each;
        break;
      }
    }
    cached.set(property, best);
    return best;
  }

  /** What `property` is when nothing declares it on `element`. */
  const initial = (element: E, property: string): Paint =>
    CURRENT_BY_DEFAULT.has(property) ? paintOf(element, "color") : NOTHING;

  /** The color `property` paints `element` with. */
  function paintOf(element: E, property: string): Paint {
    for (let at: E | null = element; at; at = elements.parent(at)) {
      const declared = winner(at, property);
      if (declared) return valueOf(at, property, declared.value);
      if (!INHERITED.has(property)) return initial(at, property);
    }
    return initial(element, property);
  }

  /** `value`, declared for `property` on `at`. */
  function valueOf(at: E, property: string, value: string): Paint {
    const word = value.toLowerCase();
    const parent = elements.parent(at);
    if (word === "inherit" || ((word === "unset" || word === "revert") && INHERITED.has(property)))
      return parent ? paintOf(parent, property) : initial(at, property);
    if (word === "initial" || word === "unset" || word === "revert") return initial(at, property);
    return read(at, at, property, value, [], new Set());
  }

  /**
   * A value as it applies on `use`, its custom properties followed from `at`, where the value was
   * declared. `currentColor` is the color of the part it is used on.
   */
  function read(
    at: E,
    use: E,
    property: string,
    value: string,
    via: readonly string[],
    seen: ReadonlySet<string>,
  ): Paint {
    const refs = varsIn(value);
    if (refs.length > 0) {
      let fixed: Paint | null = null;
      for (const { name, fallback } of refs) {
        const paint = follow(at, use, property, name, fallback, via, seen);
        if (paint.kind === "token") return paint;
        fixed ??= paint.kind === "fixed" ? paint : null;
      }
      return fixed ?? NOTHING;
    }
    if (/(?<![\w-])currentcolor(?![\w-])/i.test(value)) {
      const parent = elements.parent(use);
      if (property !== "color") return paintOf(use, "color");
      return parent ? paintOf(parent, "color") : NOTHING;
    }
    if (/^(transparent|none)$/i.test(value) || value === "") return NOTHING;
    return { kind: "fixed", value };
  }

  /** The custom property `name` as it is at `at`, followed to a theme color or a literal. */
  function follow(
    at: E,
    use: E,
    property: string,
    name: string,
    fallback: string | null,
    via: readonly string[],
    seen: ReadonlySet<string>,
  ): Paint {
    if (seen.has(name)) return NOTHING; // a cycle makes every property in it invalid
    const next = new Set(seen).add(name);
    for (let from: E | null = at; from; from = elements.parent(from)) {
      const declared = winner(from, name);
      if (!declared) continue;
      if (THEME.has(name) && elements.parent(from) === null)
        return { kind: "token", token: name, via };
      const word = declared.value.toLowerCase();
      if (word === "inherit" || word === "unset") continue;
      if (word === "initial" || declared.value === "")
        return fallback === null ? NOTHING : read(at, use, property, fallback, via, next);
      return read(from, use, property, declared.value, [...via, name], next);
    }
    if (THEME.has(name)) return { kind: "token", token: name, via };
    return fallback === null ? NOTHING : read(at, use, property, fallback, via, next);
  }

  /** The fill a part shows: its own background, or the nearest painted ancestor's, and whose. */
  function fillBehind(element: E): { paint: Paint; at: E } | null {
    for (let at: E | null = element; at; at = elements.parent(at)) {
      const paint = paintOf(at, "background-color");
      if (paint.kind !== "none") return { paint, at };
    }
    return null;
  }

  return { winner, paintOf, fillBehind };
}

/**
 * The custom properties that lead to `token` somewhere: those whose value names it, or names one
 * that does. Where each applies is settled per part by the resolver.
 */
export function aliasesOf(record: StyleRecord, token: string): Set<string> {
  const names = new Set([token]);
  const customs = [...record.byProperty.entries()].filter(([property]) =>
    property.startsWith("--"),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const [property, declarations] of customs) {
      if (names.has(property)) continue;
      if (declarations.some(({ value }) => varsIn(value).some(({ name }) => names.has(name)))) {
        names.add(property);
        grew = true;
      }
    }
  }
  return names;
}

/**
 * Every shown part painted with `token`, by any of its color properties. A part counts once,
 * whichever properties paint it; its box is its block when it is filled, outlined or shadowed with
 * the color, and its text's box when only its text or icon is.
 */
export function usesOf<E>(
  record: StyleRecord,
  elements: ShownElements<E>,
  token: string,
): Use<E>[] {
  const resolve = resolver(record, elements);
  const names = aliasesOf(record, token);
  const uses = new Map<E, Use<E>>();
  const tried = new Set<string>();
  const paints = (element: E, property: string) => {
    const paint = resolve.paintOf(element, property);
    return paint.kind === "token" && paint.token === token;
  };
  /** Parts whose box so far is their text's: a fill found later widens it to the block. */
  const hugged = new Set<E>();
  const add = (element: E, property: ColorProperty, hug: boolean) => {
    const use = uses.get(element);
    if (use) {
      if (!use.properties.includes(property)) use.properties.push(property);
      if (!hug && hugged.delete(element)) use.box = elements.box(element, false) ?? use.box;
      return;
    }
    const box = elements.box(element, hug);
    if (!box) return;
    uses.set(element, { element, properties: [property], box });
    if (hug) hugged.add(element);
  };
  for (const property of COLOR_PROPERTIES) {
    const inherited = INHERITED.has(property);
    for (const declaration of record.byProperty.get(property) ?? []) {
      const named = varsIn(declaration.value).some(({ name }) => names.has(name));
      if (!named && !/currentcolor|inherit/i.test(declaration.value)) continue;
      const key = `${property} ${declaration.selector}`;
      if (tried.has(key)) continue;
      tried.add(key);
      for (const element of elements.select(declaration.selector)) {
        if (!paints(element, property)) continue;
        if (!inherited) add(element, property, false);
        else
          for (const mark of elements.marks(element))
            if (paints(mark, property)) add(mark, property, true);
      }
    }
  }
  return [...uses.values()];
}
