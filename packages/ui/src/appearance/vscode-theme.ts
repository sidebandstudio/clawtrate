// A VS Code color theme file, read as colors and nothing else. The text is parsed here, by a small
// bounded reader of JSON with comments and trailing commas, into maps and arrays that never leave
// this file. The result is built key by key from the lists below: the ten roles a theme sets, the
// per-color overrides the editor accepts, and five code colors. Every value in it is a literal hex
// color rewritten in this code's own form, or a cleaned plain-text name. Nothing in the file is
// followed or evaluated: an `include`, a `tokenColors` path, a URL or a font is never read.

import {
  contrastOf,
  DARK_BELOW,
  luminanceOf,
  readableOn,
  type Mode,
  type Palette,
} from "./colour.ts";
import { themeTokens } from "./paint.ts";
import { cleanName, defaults, FILE_COLOURS, FILE_LIMIT, paletteGiven } from "./theme-file.ts";
import {
  over,
  readOverrides,
  themeColors,
  type ThemePalette,
  type TokenName,
} from "./theme-overrides.ts";

/** Deeper than any theme file nests (a rule's scope list is four levels down). */
const DEPTH_LIMIT = 16;
/** Longer than any color, name, scope list or number a theme writes. */
const STRING_LIMIT = 4096;
/** More entries than any object or list in a theme file: about 800 colors exist to set. */
const ENTRY_LIMIT = 1024;
/** More `tokenColors` rules than a theme writes. */
const RULE_LIMIT = 1024;
/** More selectors than one rule lists. */
const SCOPE_LIMIT = 256;

/** The four sentences a refusal says, whatever the reason inside them. */
export const VSCODE_THEME_LINES = {
  notTheme: "That isn't a VS Code color theme file.",
  tooComplex: "This theme file is too large or too complex to read.",
  twice: "This theme file gives the same setting two different values.",
  noColours: "This theme file has no colors Clawtrate can use.",
};

/** The code colors a theme can give, each standing in for one group of highlighted code. */
export type CodeGroup = "comment" | "keyword" | "string" | "literal" | "name";
export type CodeColors = Partial<Record<CodeGroup, string>>;

export type VscodeTheme =
  | {
      ok: true;
      name: string;
      /** The appearance the file describes. */
      side: Mode;
      /** True when the file doesn't say: the side is suggested from its background's lightness. */
      suggested: boolean;
      /** The ten roles, and the overrides where the file's color differs from what they give. */
      palette: ThemePalette;
      /** Code colors, each readable on both code backgrounds of this side. Not painted yet. */
      code: CodeColors;
    }
  | { ok: false; line: string };

/** Each role and the file's colors it is read from, the first present winning. */
const ROLE_SOURCES: ReadonlyArray<readonly [keyof Palette, readonly string[]]> = [
  ["canvas", ["editor.background"]],
  ["sidebar", ["sideBar.background", "activityBar.background"]],
  ["raised", ["editorWidget.background", "menu.background"]],
  ["text", ["editor.foreground", "foreground"]],
  ["muted", ["descriptionForeground"]],
  ["accent", ["textLink.foreground", "focusBorder", "button.background"]],
  ["message", ["button.background"]],
  ["second", ["activityBarBadge.background"]],
  ["warning", ["editorWarning.foreground", "notificationsWarningIcon.foreground"]],
  ["error", ["editorError.foreground", "errorForeground"]],
];

/** Each override and the file's colors it is read from, the first present winning. */
const TOKEN_SOURCES: ReadonlyArray<readonly [TokenName, readonly string[]]> = [
  ["--bg-inset", ["input.background"]],
  ["--bg-code", ["textCodeBlock.background"]],
  ["--bg-hover", ["list.hoverBackground"]],
  ["--bg-selected", ["list.activeSelectionBackground"]],
  ["--text-faint", ["disabledForeground"]],
  ["--border", ["panel.border", "sideBar.border"]],
  ["--border-strong", ["contrastBorder"]],
  ["--button-fill", ["button.secondaryBackground"]],
  ["--button-fill-hover", ["button.secondaryHoverBackground"]],
  ["--button-line", ["button.border"]],
  ["--diff-add", ["diffEditor.insertedTextBackground"]],
  ["--diff-del", ["diffEditor.removedTextBackground"]],
  ["--chart-1", ["charts.blue"]],
  ["--chart-2", ["charts.orange"]],
  ["--chart-3", ["charts.green"]],
  ["--chart-4", ["charts.yellow"]],
  ["--chart-5", ["charts.purple"]],
  ["--chart-6", ["charts.red"]],
];

/** Each code group's scope families, in the order they are tried. */
const CODE_FAMILIES: ReadonlyArray<readonly [CodeGroup, readonly string[]]> = [
  ["comment", ["comment", "punctuation.definition.comment", "markup.quote"]],
  ["keyword", ["keyword", "storage", "support.function", "meta"]],
  ["string", ["string", "string.regexp", "constant.other.symbol", "markup.inserted"]],
  ["literal", ["constant.numeric", "constant.language", "variable", "markup.deleted"]],
  [
    "name",
    ["entity.name", "entity.other.attribute-name", "support.type", "variable.other.property"],
  ],
];
const FAMILIES = CODE_FAMILIES.flatMap(([, families]) => families);

/**
 * Each group stands in for an app color in code; it is held to that color's floor on the code
 * backgrounds (paint.ts, `legible`).
 */
const CODE_FLOORS: Readonly<Record<CodeGroup, number>> = {
  comment: 4.62,
  keyword: 4.66,
  string: 4.6,
  literal: 4.6,
  name: 6.3,
};

/** A refusal, carried out of the reading to the one place that returns it. */
class Refused {
  readonly line: string;
  constructor(line: string) {
    this.line = line;
  }
}

/**
 * A number as the file writes it, never evaluated: its significant digits and power of ten, one
 * form for each value, so two numbers compare exactly however large, small or long they are.
 */
class Numeral {
  readonly value: string;
  constructor(written: string) {
    const [, sign, whole, fraction = "", power = "0"] =
      /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(written)!;
    const digits = whole! + fraction;
    const lead = digits.search(/[1-9]/);
    // The trailing zeros, found by one pass back from the end.
    let end = digits.length;
    while (end > lead && digits[end - 1] === "0") end--;
    this.value =
      lead < 0
        ? "0"
        : `${sign}${digits.slice(lead, end)}e${BigInt(power) + BigInt(whole!.length - lead)}`;
  }
}

/** A parsed value: objects as maps, so no key reaches a prototype. */
export type Json = string | Numeral | boolean | null | Json[] | Map<string, Json>;

/** Two parsed values the same. */
function same(a: Json, b: Json): boolean {
  if (a instanceof Numeral) return b instanceof Numeral && a.value === b.value;
  if (a instanceof Map)
    return (
      b instanceof Map &&
      a.size === b.size &&
      [...a].every(([key, value]) => b.has(key) && same(value, b.get(key)!))
    );
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((value, i) => same(value, b[i]!));
  return a === b;
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/**
 * JSON, with `//` and `/* *\/` comments and a comma before a closing bracket allowed. Objects come
 * back as maps, so no key can reach a prototype. A key written twice with different values, or
 * anything past the bounds, is refused.
 */
function parse(text: string): Json {
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const malformed = () => new Refused(VSCODE_THEME_LINES.notTheme);
  const tooComplex = () => new Refused(VSCODE_THEME_LINES.tooComplex);
  function space() {
    for (;;) {
      const c = text[at];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") at++;
      else if (c === "/" && text[at + 1] === "/") {
        // A line ends at a line feed or a carriage return, whichever the file uses.
        while (at < text.length && text[at] !== "\n" && text[at] !== "\r") at++;
      } else if (c === "/" && text[at + 1] === "*") {
        const end = text.indexOf("*/", at + 2);
        if (end < 0) throw malformed();
        at = end + 2;
      } else return;
    }
  }
  function string(): string {
    at++;
    let out = "";
    for (;;) {
      if (out.length > STRING_LIMIT) throw tooComplex();
      const c = text[at++];
      if (c === undefined || c < " ") throw malformed();
      if (c === '"') return out;
      if (c !== "\\") {
        out += c;
        continue;
      }
      const e = text[at++];
      if (e === "u") {
        const hex = text.slice(at, at + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw malformed();
        out += String.fromCharCode(Number.parseInt(hex, 16));
        at += 4;
      } else if (e !== undefined && Object.hasOwn(ESCAPES, e)) out += ESCAPES[e];
      else throw malformed();
    }
  }
  /** The items of a list or an object, up to `close`, each read by `item`. */
  function items(close: string, item: () => void) {
    at++;
    space();
    if (text[at] === close) return void at++;
    for (let count = 1; ; count++) {
      if (count > ENTRY_LIMIT) throw tooComplex();
      item();
      space();
      if (text[at] === ",") {
        at++;
        space();
        if (text[at] === close) return void at++;
      } else if (text[at] === close) return void at++;
      else throw malformed();
    }
  }
  function value(depth: number): Json {
    if (depth > DEPTH_LIMIT) throw tooComplex();
    space();
    const c = text[at];
    if (c === "{") {
      const map = new Map<string, Json>();
      items("}", () => {
        if (text[at] !== '"') throw malformed();
        const key = string();
        space();
        if (text[at++] !== ":") throw malformed();
        const entry = value(depth + 1);
        if (map.has(key) && !same(map.get(key)!, entry))
          throw new Refused(VSCODE_THEME_LINES.twice);
        map.set(key, entry);
      });
      return map;
    }
    if (c === "[") {
      const list: Json[] = [];
      items("]", () => list.push(value(depth + 1)));
      return list;
    }
    if (c === '"') return string();
    for (const [word, literal] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return literal;
      }
    }
    NUMBER.lastIndex = at;
    const number = NUMBER.exec(text);
    if (!number) throw malformed();
    if (number[0].length > STRING_LIMIT) throw tooComplex();
    at += number[0].length;
    return new Numeral(number[0]);
  }
  const root = value(1);
  space();
  if (at !== text.length) throw malformed();
  return root;
}

/**
 * A literal hex color, `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`, as `#rrggbb`, or `#rrggbbaa` when
 * it is see-through; null for anything else.
 */
export function hexColor(value: Json | undefined): string | null {
  if (typeof value !== "string") return null;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (!hex) return null;
  let body = hex[1]!.toLowerCase();
  if (body.length <= 4) body = [...body].map((c) => c + c).join("");
  if (body.endsWith("ff") && body.length === 8) body = body.slice(0, 6);
  return `#${body}`;
}

const isMap = (value: Json | undefined): value is Map<string, Json> => value instanceof Map;

/** A selector the reader understands: dotted scope names, nothing else. */
const SIMPLE_SCOPE = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i;

/** Whether `scope` is `family` or a scope inside it, on a dot. */
const within = (scope: string, family: string) =>
  scope === family || scope.startsWith(`${family}.`);
const depthOf = (scope: string) => scope.split(".").length;

/** A rule from `tokenColors`: how well it gives each family's color, and its literal foreground. */
type Rule = { families: Map<string, number>; foreground: string | null; unscoped: boolean };

function readRules(value: Json | undefined): Rule[] {
  // A path to another file is never followed: a theme that names one has no rules here.
  if (value === undefined || typeof value === "string") return [];
  if (!Array.isArray(value)) throw new Refused(VSCODE_THEME_LINES.notTheme);
  if (value.length > RULE_LIMIT) throw new Refused(VSCODE_THEME_LINES.tooComplex);
  return value.map((rule): Rule => {
    if (!isMap(rule)) throw new Refused(VSCODE_THEME_LINES.notTheme);
    const scope = rule.get("scope");
    const written =
      scope === undefined
        ? []
        : typeof scope === "string"
          ? [scope]
          : Array.isArray(scope)
            ? scope
            : null;
    if (!written || written.some((each) => typeof each !== "string"))
      throw new Refused(VSCODE_THEME_LINES.notTheme);
    const selectors = (written as string[]).flatMap((each) => each.split(","));
    if (selectors.length > SCOPE_LIMIT) throw new Refused(VSCODE_THEME_LINES.tooComplex);
    const families = new Map<string, number>();
    for (const each of selectors) {
      const scope = each.trim();
      if (!SIMPLE_SCOPE.test(scope)) continue;
      for (const [family, score] of familiesOf(scope))
        families.set(family, Math.max(score, families.get(family) ?? -Infinity));
    }
    const settings = rule.get("settings");
    if (settings !== undefined && !isMap(settings)) throw new Refused(VSCODE_THEME_LINES.notTheme);
    const unscoped = selectors.every((each) => each.trim() === "");
    const used = unscoped || families.size > 0;
    const raw = settings?.get("foreground");
    const foreground = raw === undefined ? null : hexColor(raw);
    // A rule the reader uses must give a color; one it doesn't use is left as it is.
    if (used && raw !== undefined && !foreground) throw new Refused(VSCODE_THEME_LINES.notTheme);
    return { families, foreground, unscoped };
  });
}

/**
 * The families `scope` gives the color of, each with how well. A selector that covers a family
 * (`constant` for `constant.numeric`) counts more the more of it it names; one inside a family
 * (`string.quoted`) counts less, and only for the nearest family it is inside.
 */
function familiesOf(scope: string): Array<[string, number]> {
  const depth = depthOf(scope);
  const nearest = FAMILIES.filter((family) => within(scope, family)).sort(
    (a, b) => depthOf(b) - depthOf(a),
  )[0];
  return FAMILIES.flatMap((family): Array<[string, number]> =>
    within(family, scope) ? [[family, depth]] : family === nearest ? [[family, -depth]] : [],
  );
}

/** Each code group's color: the first of its families any rule gives, best match, last on a tie. */
function codeColours(rules: readonly Rule[]): CodeColors {
  const found: CodeColors = {};
  for (const [group, families] of CODE_FAMILIES) {
    for (const family of families) {
      let best: { score: number; color: string } | undefined;
      for (const rule of rules) {
        const score = rule.families.get(family);
        if (rule.foreground && score !== undefined && (!best || score >= best.score))
          best = { score, color: rule.foreground };
      }
      if (best) {
        found[group] = best.color;
        break;
      }
    }
  }
  return found;
}

/** `color` readable on both code backgrounds at `floor`, or undefined when it can't be. */
function readableCode(color: string, painted: Record<string, string>, mode: Mode, floor: number) {
  const backgrounds = [painted["--bg-pane"]!, painted["--bg-bubble"]!];
  const hardest = backgrounds.sort(
    (a, b) => (mode === "dark" ? -1 : 1) * (luminanceOf(a) - luminanceOf(b)),
  )[0]!;
  const readable = readableOn(over(color, hardest), hardest, floor);
  return backgrounds.every((surface) => contrastOf(readable, surface) >= floor - 0.01)
    ? readable
    : undefined;
}

/** Whether the text is over the size limit, checked before anything else. */
// A text never has fewer bytes than characters, so one with too many characters is refused before
// it is measured in bytes.
const tooLarge = (text: string) =>
  text.length > FILE_LIMIT || new TextEncoder().encode(text).length > FILE_LIMIT;

/**
 * The text parsed as the reader parses it, comments and trailing commas allowed, within the same
 * limits; or the reader's own sentence for why it can't be. Never throws.
 */
export function parseThemeText(
  text: string,
): { ok: true; value: Json } | { ok: false; line: string } {
  try {
    if (tooLarge(text)) return { ok: false, line: VSCODE_THEME_LINES.tooComplex };
    return { ok: true, value: parse(text) };
  } catch (error) {
    return { ok: false, line: error instanceof Refused ? error.line : VSCODE_THEME_LINES.notTheme };
  }
}

function read(text: string): VscodeTheme {
  if (tooLarge(text)) return { ok: false, line: VSCODE_THEME_LINES.tooComplex };
  const root = parse(text);
  if (!isMap(root)) return { ok: false, line: VSCODE_THEME_LINES.notTheme };
  const colors = root.get("colors");
  if (colors !== undefined && !isMap(colors))
    return { ok: false, line: VSCODE_THEME_LINES.notTheme };
  const rules = readRules(root.get("tokenColors"));

  /** The first of `keys` the file sets, as a color. Any of them set to what isn't a color
   * refuses, a later one too. */
  const first = (keys: readonly string[]) => {
    let found: string | undefined;
    for (const key of keys) {
      const raw = colors?.get(key);
      if (raw === undefined) continue;
      const color = hexColor(raw);
      if (!color) throw new Refused(VSCODE_THEME_LINES.notTheme);
      found ??= color;
    }
    return found;
  };

  const given = new Map<keyof Palette, string>();
  for (const [role, keys] of ROLE_SOURCES) {
    const color = first(keys);
    if (color) given.set(role, color);
  }
  // A rule with no scope sets the editor's text when the colors leave it out.
  const unscoped = rules.filter((rule) => rule.unscoped && rule.foreground).at(-1);
  if (!given.has("text") && unscoped) given.set("text", unscoped.foreground!);
  const picked = new Map<TokenName, string>();
  for (const [token, keys] of TOKEN_SOURCES) {
    const color = first(keys);
    if (color) picked.set(token, color);
  }
  const code = codeColours(rules);
  if (!given.size && !picked.size && !Object.keys(code).length)
    return { ok: false, line: VSCODE_THEME_LINES.noColours };

  // High contrast names its side as plainly as the other two.
  const type = root.get("type");
  const declared =
    type === "light" || type === "hcLight" || type === "hc-light"
      ? "light"
      : type === "dark" || type === "hcDark" || type === "hc-black"
        ? "dark"
        : undefined;
  const background = given.get("canvas");
  const side: Mode = declared ?? sideByBackground(background);

  // Roles are solid: a see-through one is laid on the background it is painted over.
  const canvas = background ? over(background, defaults(side).canvas) : undefined;
  const found: Partial<Palette> = {};
  for (const [role] of ROLE_SOURCES) {
    const color = given.get(role);
    if (color)
      found[role] = role === "canvas" ? canvas! : over(color, canvas ?? defaults(side).canvas);
  }
  const roles = paletteGiven(side, found);
  const base = themeTokens(roles, side, "accent");
  const tokens: Partial<Record<TokenName, string>> = {};
  for (const [token, color] of picked) if (base[token] !== color) tokens[token] = color;
  // The overrides must come back whole from the reader every theme's overrides pass through.
  const checked = readOverrides(tokens);
  const pickedKeys = Object.keys(tokens) as TokenName[];
  if (
    checked === null ||
    Object.keys(checked ?? {}).length !== pickedKeys.length ||
    pickedKeys.some((key) => checked?.[key] !== tokens[key]) ||
    FILE_COLOURS.some(([, role]) => !/^#[0-9a-f]{6}$/.test(roles[role]))
  )
    return { ok: false, line: VSCODE_THEME_LINES.notTheme };
  const palette: ThemePalette = { ...roles, ...(checked ? { tokens: checked } : {}) };

  const painted = themeColors(palette, side, "accent");
  const readable: CodeColors = {};
  for (const [group] of CODE_FAMILIES) {
    const color = code[group];
    const kept = color && readableCode(color, painted, side, CODE_FLOORS[group]);
    if (kept) readable[group] = kept;
  }

  const name = root.get("name");
  return {
    ok: true,
    name: cleanName(typeof name === "string" ? name : "") || "Imported theme",
    side,
    suggested: !declared,
    palette,
    code: readable,
  };
}

/**
 * The side a file's background suggests when the file names none: light from the lightness where
 * black and white text read alike (`DARK_BELOW`) up, dark below it. A file with no background, or
 * one that shows nothing (`#rrggbb00`), is dark, the app's own default side.
 */
export function sideByBackground(background: string | undefined): Mode {
  const shown = background?.length === 9 && background.endsWith("00") ? undefined : background;
  return shown && luminanceOf(shown.slice(0, 7)) >= DARK_BELOW ? "light" : "dark";
}

/**
 * One VS Code color theme file's text as one side of a theme: its colors in the app's form, or a
 * plain refusal. Never throws, and a refusal carries nothing read from the file.
 */
export function readVscodeTheme(text: string): VscodeTheme {
  try {
    return read(text);
  } catch (error) {
    return { ok: false, line: error instanceof Refused ? error.line : VSCODE_THEME_LINES.notTheme };
  }
}
