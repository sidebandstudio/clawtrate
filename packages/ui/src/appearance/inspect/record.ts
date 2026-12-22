// The record: what the app's own stylesheets say each part is painted with. Every declaration of a
// color property (literals too, since a literal can win) and every custom property, one entry per
// selector of a selector list, with what the cascade ranks it by. resolve.ts picks winners from it;
// nothing here looks at a computed color. Read once when Inspect opens, and again when a sheet is
// added.
//
// Limits:
// - An `@import`ed sheet that can't be read stops the reading. The app imports none.
// - A layer block is read as plain rules. The app has none.
// - A container query is judged by `containerQueryHolds`' size forms only.
// - An unnamed size query is answered by the nearest size container, whatever axes it measures.
//   The app's unnamed size queries ask only for a width, and its one height query names a
//   container of both axes.
// - A scroll-state query never holds. The app has one, `@container scroll-state(stuck: bottom)` in
//   setup/first-run.css, which draws the first-run footer's top border while the page scrolls
//   under it; that border is never counted as a use.

/** The properties a part is painted with, as longhands. */
export const COLOR_PROPERTIES = [
  "color",
  "background-color",
  // Only its gradients: a picture paints no theme color.
  "background-image",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "box-shadow",
  "fill",
  "stroke",
  "caret-color",
  "text-decoration-color",
] as const;
export type ColorProperty = (typeof COLOR_PROPERTIES)[number];

/** The color properties a part takes from its parent when it declares none. */
export const INHERITED: ReadonlySet<string> = new Set(["color", "fill", "stroke", "caret-color"]);

/** Ids, then classes, attributes and pseudo-classes, then types and pseudo-elements. */
export type Specificity = readonly [number, number, number];

/** A container query a declaration sits in; the element adapter says whether it holds. */
export type ContainerCondition = { name: string | null; query: string };

export type Declaration = {
  /**
   * One complex selector: a selector list is recorded once per part. For a pseudo-element's rule,
   * the selector of the part it belongs to (`.input` for `.input::placeholder`).
   */
  selector: string;
  /** The pseudo-element the rule paints (`placeholder`, `before`); none for the part itself. */
  pseudo?: string;
  /** A color property's longhand, or a custom property. */
  property: string;
  value: string;
  important: boolean;
  specificity: Specificity;
  /** What a part must have to match: the rightmost id, class or type, or `*` (keyOf). */
  key: string;
  /** Source order: a later declaration wins a tie. */
  order: number;
  /** The container queries it sits in, outermost first. */
  containers?: readonly ContainerCondition[];
};

export type StyleRecord = {
  /** The declarations of each property, in source order. */
  byProperty: ReadonlyMap<string, readonly Declaration[]>;
  size: number;
};

/** A style rule as written: what the CSSOM reading below hands over, and what tests write. */
export type RuleSource = {
  selector: string;
  declarations: readonly { property: string; value: string; important?: boolean }[];
  containers?: readonly ContainerCondition[];
};

const SIDES = ["top", "right", "bottom", "left"] as const;
const side = (each: string) => `border-${each}-color`;

/** A logical longhand as the physical one it paints, left to right and top to bottom. */
const LOGICAL: Readonly<Record<string, string>> = {
  "border-block-start-color": "border-top-color",
  "border-block-end-color": "border-bottom-color",
  "border-inline-start-color": "border-left-color",
  "border-inline-end-color": "border-right-color",
};

/** The color longhands each shorthand sets. */
const SHORTHANDS: Readonly<Record<string, readonly string[]>> = {
  background: ["background-color", "background-image"],
  border: SIDES.map(side),
  "border-color": SIDES.map(side),
  ...Object.fromEntries(SIDES.map((each) => [`border-${each}`, [side(each)]])),
  "border-block": ["border-top-color", "border-bottom-color"],
  "border-block-color": ["border-top-color", "border-bottom-color"],
  "border-inline": ["border-left-color", "border-right-color"],
  "border-inline-color": ["border-left-color", "border-right-color"],
  "border-block-start": ["border-top-color"],
  "border-block-end": ["border-bottom-color"],
  "border-inline-start": ["border-left-color"],
  "border-inline-end": ["border-right-color"],
  outline: ["outline-color"],
  "text-decoration": ["text-decoration-color"],
};

/**
 * The shorthands that can have set a longhand, most particular first. A longhand set by a
 * shorthand that names a custom property has no value of its own in the CSSOM (it waits for the
 * substitution), so its value is read from the shorthand.
 */
const SET_BY: Readonly<Record<string, readonly string[]>> = {
  "background-color": ["background"],
  "background-image": ["background"],
  ...Object.fromEntries(
    SIDES.map((each) => [side(each), [`border-${each}`, "border-color", "border"]]),
  ),
  ...Object.fromEntries(
    (["block", "inline"] as const).flatMap((axis) =>
      (["start", "end"] as const).map((end) => [
        `border-${axis}-${end}-color`,
        [`border-${axis}-${end}`, `border-${axis}-color`, `border-${axis}`],
      ]),
    ),
  ),
  "outline-color": ["outline"],
  "text-decoration-color": ["text-decoration"],
};

const COLOR = new Set<string>(COLOR_PROPERTIES);

/** CSS's named colors (CSS Color 4), but `transparent` and `currentColor`. */
export const NAMED_COLORS: ReadonlySet<string> = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue " +
    "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk " +
    "crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki " +
    "darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue " +
    "dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite " +
    "gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen " +
    "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream " +
    "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum " +
    "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen " +
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
  ).split(" "),
);

/** `value` split at its own commas: not those inside a function or quotes. */
export function splitTop(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let at = 0; at < value.length; at += 1) {
    const char = value[at]!;
    if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, at).trim());
      start = at + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
}

/** A picture in a background layer: what paints the image, not the color under it. */
const IMAGE =
  /(?<![\w-])(?:url|(?:repeating-)?(?:linear|radial|conic)-gradient|image|image-set|-webkit-image-set|cross-fade|element|paint)\(/gi;

/** `layer` split into its pictures and the rest, each function whole. */
function imagesIn(layer: string): { images: string[]; rest: string } {
  const images: string[] = [];
  let rest = "";
  let from = 0;
  IMAGE.lastIndex = 0;
  for (let match = IMAGE.exec(layer); match; match = IMAGE.exec(layer)) {
    let depth = 0;
    let at = match.index + match[0].length - 1;
    for (; at < layer.length; at += 1) {
      if (layer[at] === "(") depth += 1;
      else if (layer[at] === ")" && --depth === 0) break;
    }
    rest += layer.slice(from, match.index);
    images.push(layer.slice(match.index, at + 1));
    from = at + 1;
    IMAGE.lastIndex = from;
  }
  return { images, rest: rest + layer.slice(from) };
}

/** Whether a value names a color at all: a custom property, a color function, a hex or a name. */
const namesColor = (value: string) =>
  /var\(|#[0-9a-f]{3,8}(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(|(?<![\w-])(?:currentcolor|transparent)(?![\w-])/i.test(
    value,
  ) ||
  value
    .toLowerCase()
    .split(/[\s,/()]+/)
    .some((word) => NAMED_COLORS.has(word));

/**
 * The part of a shorthand's value that `longhand` takes: a background's color is in its last layer
 * and its gradients are pictures; a border, outline or decoration that names no color takes its
 * initial one. Null when the longhand takes nothing worth recording (a background with no
 * gradient).
 */
export function partOf(written: string, longhand: string, value: string): string | null {
  // A CSS-wide keyword is the whole of every longhand it sets.
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(value.trim())) return value;
  if (written === "background") {
    const layers = splitTop(value).map(imagesIn);
    if (longhand === "background-image") {
      const gradients = layers
        .flatMap(({ images }) => images)
        .filter((each) => !/^url\(/i.test(each));
      return gradients.length ? gradients.join(", ") : null;
    }
    const last = layers.at(-1)!.rest;
    return namesColor(last) ? last.trim() : "transparent";
  }
  if (written === longhand || written.startsWith("--") || longhand === "background-image")
    return value;
  if (SHORTHANDS[written] && !namesColor(value)) return "currentcolor";
  return value;
}

/** Pseudo-elements a part draws that Inspect counts as the part's own. */
export const PSEUDO_PARTS: ReadonlySet<string> = new Set([
  "before",
  "after",
  "placeholder",
  "marker",
  "first-line",
  "first-letter",
]);

/**
 * A selector whose last compound ends in a pseudo-element, as the part's selector and the
 * pseudo-element's name; null for a selector of the part itself.
 */
export function pseudoOf(selector: string): { host: string; pseudo: string } | null {
  const found = /(::?)([\w-]+(?:\([^()]*\))?)$/.exec(selector);
  if (!found) return null;
  const name = found[2]!.toLowerCase();
  if (found[1] === ":" && !OLD_PSEUDO_ELEMENTS.has(name)) return null;
  const before = selector.slice(0, found.index);
  const host = before.trim();
  // A combinator just before it (`.a > ::before`, `.a ::before`) means any part there.
  const any = host === "" || /[>+~]$/.test(host) || /\s$/.test(before);
  return { host: any ? `${host} *`.trim() : host, pseudo: name };
}

/** The physical color longhands a written property sets; none for any other property. */
function longhandsOf(property: string): readonly string[] {
  if (property.startsWith("--")) return [property];
  const physical = LOGICAL[property] ?? property;
  if (COLOR.has(physical)) return [physical];
  return SHORTHANDS[property] ?? [];
}

/** The part of a CSSOM declaration block the reading uses. */
export type StyleLike = {
  readonly length: number;
  readonly [index: number]: string;
  getPropertyValue(property: string): string;
  getPropertyPriority(property: string): string;
};

/**
 * A color longhand or custom property as `style` declares it, read from its shorthand when it is
 * waiting for a substitution; null when it declares none.
 */
export function declaredIn(
  style: StyleLike,
  property: string,
): { value: string; important: boolean } | null {
  const own = style.getPropertyValue(property).trim();
  if (own) {
    const value = property === "background-image" ? partOf("background", property, own) : own;
    return value === null
      ? null
      : { value, important: style.getPropertyPriority(property) === "important" };
  }
  for (const shorthand of SET_BY[property] ?? []) {
    const written = style.getPropertyValue(shorthand).trim();
    if (!written) continue;
    const value = partOf(shorthand, property, written);
    if (value === null) return null;
    return { value, important: style.getPropertyPriority(shorthand) === "important" };
  }
  return null;
}

/**
 * Where the escape starting at `at` (a backslash) ends: one character, or up to six hex digits and
 * the one space that ends them, as in `.\31 0x`.
 */
function escapeEnd(text: string, at: number): number {
  const hex = /^[0-9a-f]{1,6}\s?/i.exec(text.slice(at + 1, at + 8));
  return at + (hex ? hex[0].length : 1);
}

/** A selector list's selectors, split at its own commas (not those inside brackets or quotes). */
export function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let at = 0; at < list.length; at += 1) {
    const char = list[at]!;
    if (char === "\\") at = escapeEnd(list, at);
    else if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(list.slice(start, at).trim());
      start = at + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts.filter(Boolean);
}

const NONE: Specificity = [0, 0, 0];
const add = (a: Specificity, b: Specificity): Specificity => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];
export const compareSpecificity = (a: Specificity, b: Specificity) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const highest = (list: string) =>
  splitSelectors(list)
    .map(specificityOf)
    .reduce((best, each) => (compareSpecificity(each, best) > 0 ? each : best), NONE);

/** Pseudo-elements still written with one colon. */
const OLD_PSEUDO_ELEMENTS = new Set(["before", "after", "first-line", "first-letter"]);

/**
 * One complex selector's specificity, as Selectors Level 4 counts it: `:is()`, `:not()` and
 * `:has()` count their most specific argument, `:where()` counts nothing, and `:nth-child(… of S)`
 * counts a pseudo-class plus S.
 */
export function specificityOf(selector: string): Specificity {
  let total = NONE;
  let at = 0;
  const ident = () => {
    const start = at;
    while (at < selector.length) {
      const char = selector[at]!;
      if (char === "\\") at = escapeEnd(selector, at) + 1;
      else if (/[\w-]/.test(char) || char.charCodeAt(0) > 127) at += 1;
      else break;
    }
    return selector.slice(start, at);
  };
  /** The text inside the brackets that open at `at`, leaving `at` after them. */
  const inside = (open: string, close: string) => {
    let depth = 0;
    let quote = "";
    const start = at + 1;
    for (; at < selector.length; at += 1) {
      const char = selector[at]!;
      if (char === "\\") at = escapeEnd(selector, at);
      else if (quote) quote = char === quote ? "" : quote;
      else if (char === '"' || char === "'") quote = char;
      else if (char === open) depth += 1;
      else if (char === close && --depth === 0) break;
    }
    at += 1;
    return selector.slice(start, at - 1);
  };
  while (at < selector.length) {
    const char = selector[at]!;
    if (char === "#") {
      at += 1;
      ident();
      total = add(total, [1, 0, 0]);
    } else if (char === ".") {
      at += 1;
      ident();
      total = add(total, [0, 1, 0]);
    } else if (char === "[") {
      inside("[", "]");
      total = add(total, [0, 1, 0]);
    } else if (char === ":") {
      const element = selector[at + 1] === ":";
      at += element ? 2 : 1;
      const name = ident().toLowerCase();
      const argument = selector[at] === "(" ? inside("(", ")") : null;
      if (element || OLD_PSEUDO_ELEMENTS.has(name)) total = add(total, [0, 0, 1]);
      else if (name === "where") continue;
      else if (["is", "not", "has", "matches", "-webkit-any"].includes(name))
        total = add(total, highest(argument ?? ""));
      else if ((name === "nth-child" || name === "nth-last-child") && argument) {
        const of = /\sof\s/i.exec(argument);
        total = add(total, [0, 1, 0]);
        if (of) total = add(total, highest(argument.slice(of.index + of[0].length)));
      } else total = add(total, [0, 1, 0]);
    } else if (/[\w-]/.test(char) || char === "\\" || char.charCodeAt(0) > 127) {
      ident();
      total = add(total, [0, 0, 1]);
    } else at += 1; // a combinator, `*`, `&`, `|` or a space
  }
  return total;
}

/**
 * What a part must have for `selector` to match it, as browsers index their rules: the rightmost
 * compound's id (`#side`), else its first class (`.rail`), else its type (`p`), else `*`. A part is
 * tried only against the rules under its own keys and `*`.
 */
export function keyOf(selector: string): string {
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let at = 0; at < selector.length; at += 1) {
    const char = selector[at]!;
    if (char === "\\") at = escapeEnd(selector, at);
    else if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (depth === 0 && /[\s>+~]/.test(char)) start = at + 1;
  }
  const compound = selector.slice(start);
  /** The name at `from`, its escapes read: `.a\:b` is the class `a:b`. */
  const name = (from: number) =>
    (/^(?:\\[0-9a-f]{1,6}\s?|\\.|[\w-]|[\u0080-\uffff])+/i.exec(compound.slice(from))?.[0] ?? "")
      .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) =>
        String.fromCodePoint(parseInt(hex, 16)),
      )
      .replace(/\\(.)/g, "$1");
  const type = compound.includes("|")
    ? ""
    : (/^[a-z][\w-]*/i.exec(compound)?.[0].toLowerCase() ?? "");
  let className = "";
  depth = 0;
  for (let at = 0; at < compound.length; at += 1) {
    const char = compound[at]!;
    if (char === "\\") at = escapeEnd(compound, at);
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (depth > 0) continue;
    else if (char === "#") return `#${name(at + 1)}`;
    else if (char === "." && !className) className = `.${name(at + 1)}`;
  }
  return className || type || "*";
}

/** The record of `rules`, in their order: shorthands become the color longhands they set. */
export function recordOf(rules: Iterable<RuleSource>): StyleRecord {
  const byProperty = new Map<string, Declaration[]>();
  let order = 0;
  let size = 0;
  for (const rule of rules) {
    const selectors = splitSelectors(rule.selector).map((selector) => {
      const pseudo = pseudoOf(selector);
      const host = pseudo?.host ?? selector;
      return {
        selector: host,
        specificity: specificityOf(selector),
        key: keyOf(host),
        ...(pseudo ? { pseudo: pseudo.pseudo } : {}),
      };
    });
    for (const { property, value, important = false } of rule.declarations) {
      const longhands = longhandsOf(property);
      if (longhands.length === 0) continue;
      order += 1;
      for (const longhand of longhands) {
        const part = partOf(property, longhand, value.trim());
        if (part === null) continue;
        let list = byProperty.get(longhand);
        if (!list) byProperty.set(longhand, (list = []));
        for (const { selector, specificity, key, pseudo } of selectors) {
          list.push({
            selector,
            ...(pseudo ? { pseudo } : {}),
            property: longhand,
            value: part,
            important,
            specificity,
            key,
            order,
            ...(rule.containers?.length ? { containers: rule.containers } : {}),
          });
          size += 1;
        }
      }
    }
  }
  return { byProperty, size };
}

/** What the reading asks of the page: whether a media or supports condition holds now. */
export type Conditions = { media(text: string): boolean; supports(text: string): boolean };

/** The part of a CSSOM rule the reading uses; each kind is told apart by what it has. */
type RuleLike = {
  readonly cssText?: string;
  readonly constructor?: { readonly name?: string };
  readonly selectorText?: string;
  readonly style?: StyleLike;
  readonly cssRules?: ArrayLike<RuleLike>;
  readonly media?: { readonly mediaText: string };
  readonly conditionText?: string;
  readonly containerName?: string;
  readonly containerQuery?: string;
  readonly styleSheet?: SheetLike | null;
};
export type SheetLike = {
  readonly cssRules: ArrayLike<RuleLike>;
  readonly media?: { readonly mediaText: string };
  readonly disabled?: boolean;
};

/**
 * The record of `sheets`, as the CSSOM holds them now: rules inside a media or supports condition
 * that doesn't hold are left out, rules inside a container query keep the query for the resolver,
 * and `@starting-style` (a state before the one shown) is left out.
 */
export function readStyleSheets(sheets: Iterable<SheetLike>, holds: Conditions): StyleRecord {
  const rules: RuleSource[] = [];
  const mediaHolds = (media?: { mediaText: string }) =>
    !media?.mediaText || holds.media(media.mediaText);
  const walk = (list: ArrayLike<RuleLike>, containers: readonly ContainerCondition[]) => {
    for (let index = 0; index < list.length; index += 1) {
      const rule = list[index]!;
      if (rule.selectorText !== undefined && rule.style) {
        if (rule.selectorText) rules.push(read(rule.selectorText, rule.style, containers));
      } else if (rule.styleSheet !== undefined) {
        if (rule.styleSheet && mediaHolds(rule.media)) walk(rule.styleSheet.cssRules, containers);
      } else if (!rule.cssRules || rule.constructor?.name === "CSSStartingStyleRule") {
        continue;
      } else if (rule.containerQuery !== undefined) {
        const name = rule.containerName || null;
        walk(rule.cssRules, [...containers, { name, query: rule.containerQuery }]);
      } else if (rule.media) {
        if (mediaHolds(rule.media)) walk(rule.cssRules, containers);
      } else if (rule.conditionText !== undefined) {
        if (holds.supports(rule.conditionText)) walk(rule.cssRules, containers);
      } else walk(rule.cssRules, containers); // a layer block: the app's stylesheets have none
    }
  };
  for (const sheet of sheets) {
    if (sheet.disabled || !mediaHolds(sheet.media)) continue;
    let list: ArrayLike<RuleLike>;
    try {
      list = sheet.cssRules;
    } catch {
      continue; // a sheet from another origin can't be read, and isn't the app's
    }
    walk(list, []);
  }
  return recordOf(rules);
}

/** One style rule's color and custom property declarations. */
function read(selector: string, style: StyleLike, containers: readonly ContainerCondition[]) {
  const declarations: { property: string; value: string; important: boolean }[] = [];
  for (let index = 0; index < style.length; index += 1) {
    const property = style[index]!;
    if (!property.startsWith("--") && !COLOR.has(LOGICAL[property] ?? property)) continue;
    const declared = declaredIn(style, property);
    if (declared) declarations.push({ property, ...declared });
  }
  return { selector, declarations, ...(containers.length ? { containers } : {}) };
}

/** The record of the page's stylesheets now. */
export function readRecord(document: Document): StyleRecord {
  const view = document.defaultView!;
  return readStyleSheets(document.styleSheets, {
    media: (text) => view.matchMedia(text).matches,
    supports: (text) => view.CSS.supports(text),
  });
}

/**
 * Whether a size container query holds for a container of `size`: `width`, `height` and
 * `aspect-ratio` in px, as ranges or with min- and max-, joined by `and`, `or` and `not`. Any
 * other query (scroll state, ems) is taken not to hold. Not read, as the app's stylesheets write
 * none of them: a value before the feature (`300px < width`), a chained range
 * (`300px < width < 700px`), and `not` or brackets around a group (`not ((a) or (b))`).
 */
export function containerQueryHolds(query: string, size: { width: number; height: number }) {
  const feature = (text: string): boolean | null => {
    const negate = /^not\s+/i.exec(text);
    if (negate) {
      const inner = feature(text.slice(negate[0].length).trim());
      return inner === null ? null : !inner;
    }
    const bare = /^\((.*)\)$/s.exec(text.trim())?.[1]?.trim();
    if (bare === undefined) return null;
    const measure = (name: string) =>
      name === "width" ? size.width : name === "height" ? size.height : size.width / size.height;
    const amount = (value: string, name: string) => {
      const ratio = /^(\d*\.?\d+)\s*\/\s*(\d*\.?\d+)$/.exec(value);
      if (ratio) return Number(ratio[1]) / Number(ratio[2]);
      const length = /^(-?\d*\.?\d+)(px)?$/.exec(value);
      if (!length || (name !== "aspect-ratio" && !length[2] && Number(length[1]) !== 0))
        return null;
      return Number(length[1]);
    };
    const named = /^(min-|max-)?(width|height|aspect-ratio)\s*:\s*(.+)$/i.exec(bare);
    if (named) {
      const name = named[2]!.toLowerCase();
      const value = amount(named[3]!.trim(), name);
      if (value === null) return null;
      const at = measure(name);
      return named[1] === "min-" ? at >= value : named[1] === "max-" ? at <= value : at === value;
    }
    const range = /^(width|height|aspect-ratio)\s*(<=|>=|<|>|=)\s*(.+)$/i.exec(bare);
    if (!range) return null;
    const name = range[1]!.toLowerCase();
    const value = amount(range[3]!.trim(), name);
    if (value === null) return null;
    const at = measure(name);
    const op = range[2];
    return op === "<"
      ? at < value
      : op === "<="
        ? at <= value
        : op === ">"
          ? at > value
          : op === ">="
            ? at >= value
            : at === value;
  };
  const any = query
    .split(/\)\s+or\s+/i)
    .map((part, index, all) => (index < all.length - 1 ? `${part})` : part));
  return any.some((alternative) => {
    const all = alternative
      .split(/\)\s+and\s+/i)
      .map((part, index, parts) => (index < parts.length - 1 ? `${part})` : part));
    return all.every((part) => feature(part.trim()) === true);
  });
}
