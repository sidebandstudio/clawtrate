// Editing one appearance. The underlying palette is the opening theme less any theme
// choices explicitly reset. Only the live palette is saved or exported.
import { paletteFrom, type Palette } from "./colour.ts";
import {
  PAINT_TOKENS,
  paintToken,
  setByTheme,
  sourceLine,
  workedOut,
  type PaintRole,
  type PaintSide,
  type PaintToken,
} from "./paint-tokens.ts";
import { FILE_COLOURS } from "./theme-file.ts";
import { opacity, themeColors, type ThemePalette, type TokenName } from "./theme-overrides.ts";

const ROLES: Record<TokenName, PaintRole> = {
  "--bg": "canvas",
  "--bg-rail": "sidebar",
  "--bg-raised": "raised",
  "--accent": "accent",
  "--text": "text",
  "--text-muted": "muted",
  "--bubble-user": "message",
  "--warn": "warning",
  "--danger": "error",
};

export function sameColors(a: ThemePalette, b: ThemePalette) {
  return (
    FILE_COLOURS.every(([, role]) => a[role] === b[role]) &&
    PAINT_TOKENS.every(({ token }) => a.tokens?.[token] === b.tokens?.[token])
  );
}

function sources(palette: ThemePalette, side: PaintSide) {
  const derived = workedOut(side.mode, palette);
  const own: Partial<Palette> = {};
  const stored = new Set<TokenName>();
  for (const { token } of PAINT_TOKENS) {
    const role = ROLES[token];
    if (role === "accent" || role === "canvas") continue;
    if (role && setByTheme(role, palette, side.mode)) own[role] = palette[role];
    if (
      palette.tokens?.[token] ||
      (role && own[role] && !(role === "message" && side.bubbles === "neutral"))
    )
      stored.add(token);
  }
  const flattened = new Map<string, TokenName>();
  const paint = palette.tokens
    ? themeColors(palette, side.mode, side.bubbles, flattened)
    : undefined;
  return { derived, own, stored, flattened, paint };
}

export function editorColors(palette: ThemePalette, side: PaintSide, underlying = palette) {
  const { canvas, accent, second } = palette;
  const current = sources(palette, side);
  const { own, derived, stored, paint } = current;
  const before = underlying === palette ? current : sources(underlying, side);
  const roleOf = (token: TokenName) =>
    token === "--bubble-user" && side.bubbles === "neutral" ? undefined : ROLES[token];

  function edit(token: TokenName, value?: string): ThemePalette {
    const role = roleOf(token);
    const tokens = { ...palette.tokens };
    delete tokens[token];
    const { tokens: _old, ...roles } = palette;
    let next = roles;
    // Pick the final Cards and menus color, preserving its underlying role for Reset.
    // A picker keeps the alpha of an imported override. The roles themselves
    // must stay six-digit colors so the saved theme can be read back.
    if (value && (!role || role === "raised" || value.length === 9)) tokens[token] = value;
    else if (role && (value || !palette.tokens?.[token])) {
      if (role === "canvas" || role === "accent") {
        // A new base can happen to match a theme choice. Keep that choice when the
        // base changes again, unless Reset removed it from the underlying theme.
        const keep = { ...own };
        for (const key of Object.values(ROLES)) {
          if (before.own[key] === palette[key]) keep[key] = palette[key];
        }
        next = paletteFrom(side.mode, {
          canvas,
          accent,
          second,
          ...keep,
          [role]: value ?? palette[role],
        });
      } else {
        next[role] = value ?? derived[role];
      }
    }
    return Object.keys(tokens).length ? { ...next, tokens } : next;
  }

  function showsThrough(key: TokenName, from: typeof current, color?: string) {
    return color && opacity(color) < 1 ? from.flattened.get(key) : undefined;
  }

  function describe(row: PaintToken) {
    const key = row.token;
    const role = roleOf(key);
    const seed = role === "canvas" || role === "accent";
    const previous = underlying.tokens?.[key];
    const override = palette.tokens?.[key];
    const prior = role && (seed ? underlying[role] : before.own[role]);
    const changed =
      override !== previous || (role !== undefined && palette[role] !== (prior ?? derived[role]));
    // File overrides sit above the ten stored roles the table describes.
    const source = sourceLine(row, side, changed ? underlying : palette);
    const suffix = (color: string | undefined, from: typeof current) => {
      const fill = showsThrough(key, from, color);
      return fill ? " + " + paintToken(fill)!.name : "";
    };
    const priorMix = suffix(previous, before);
    const base = seed && !priorMix;
    const words = previous && !base ? "Set by this theme" + priorMix : source.words;
    const line = !changed
      ? words
      : "Set here" +
        suffix(override, current) +
        " · was " +
        (base
          ? (previous?.slice(0, 7) ?? prior)
          : !previous && source.kind === "same"
            ? "the same in every theme"
            : words[0]!.toLowerCase() + words.slice(1));
    const chosen =
      override ?? (role && role !== "raised" && (seed || own[role]) ? palette[role] : undefined);
    const reset = () => {
      if (!changed) {
        // Dropping a theme choice also changes the starting point for the next edit.
        const next = edit(key);
        return { palette: next, underlying: editorColors(underlying, side).edit(key) };
      }
      const next = edit(key, role === "raised" ? undefined : prior);
      if (previous) next.tokens = { ...next.tokens, [key]: previous };
      return { palette: next, underlying };
    };
    return {
      line,
      // A choice can still mix in Background without being worked out from the bases.
      derivedFrom: !changed && !override && source.kind === "from" ? source.rows : [],
      chosen,
      reset: changed || (previous && !base) || source.kind === "theme" ? reset : undefined,
    };
  }

  // Follow the same inputs as the row's source line, without parsing its words.
  function inputs(row: PaintToken): readonly TokenName[] {
    const pick = palette.tokens?.[row.token];
    if (pick) {
      const fill = showsThrough(row.token, current, pick);
      return fill ? [fill] : [];
    }
    const source = sourceLine(row, side, palette);
    return "rows" in source ? source.rows.map((input) => input.token) : [];
  }

  // A person can pick the exact worked-out value over a theme choice.
  // It still says “Set here” until Reset, even though the values now match.
  let extraCount = stored.size;
  for (const key of before.stored)
    if (!stored.has(key) && describe(paintToken(key)!).reset) extraCount++;
  return { extraCount, edit, describe, roleOf, paint, inputs };
}

export function paintColor(value: string) {
  return value === "transparent" ? "#00000000" : value.slice(value.lastIndexOf("#"));
}
