// Every color a theme sets: the tokens `themeTokens` (paint.ts) gives a value, each with the name a
// person reads and the group it is shown in. Where each comes from is read from what paint.ts and
// `paletteFrom` (colour.ts) state each color is made from, for the side shown (the appearance and
// the message style in use) and the theme shown: `sourceLine`, the colors that change it when they
// change. Those that change it only when a contrast check fails are kept apart, in `readableList`,
// and not said. Whether a value has an
// opacity is the value's own: the editor shows one as a color and an opacity, never as eight-digit
// hex. Words a person reads say "color".

import { paletteFrom, workedFrom, type Mode, type Palette, type WorkedRole } from "./colour.ts";
import { paintInputs, type PaintRole, type PaintSide } from "./paint.ts";

export type { PaintRole, PaintSide } from "./paint.ts";

export type PaintGroup =
  | "Surfaces"
  | "Text"
  | "Accent"
  | "Your messages"
  | "Lines"
  | "Buttons"
  | "Status"
  | "Changes"
  | "Code"
  | "Charts"
  | "Shadows";

export type PaintToken = {
  /** The custom property the app paints with. */
  token: `--${string}`;
  /** The name a person reads. */
  name: string;
  group: PaintGroup;
};

/** The groups in the order the editor shows them. */
export const PAINT_GROUPS: readonly PaintGroup[] = [
  "Surfaces",
  "Text",
  "Accent",
  "Your messages",
  "Lines",
  "Buttons",
  "Status",
  "Changes",
  "Code",
  "Charts",
  "Shadows",
];

/** The table, by group, in the order the editor shows it. */
export const PAINT_TOKENS: readonly PaintToken[] = [
  { token: "--bg", name: "Background", group: "Surfaces" },
  { token: "--bg-pane", name: "Chat and side panel", group: "Surfaces" },
  { token: "--bg-rail", name: "Sidebar", group: "Surfaces" },
  { token: "--bg-raised", name: "Cards and menus", group: "Surfaces" },
  { token: "--bg-bubble", name: "Bot messages", group: "Surfaces" },
  { token: "--bg-inset", name: "Fields", group: "Surfaces" },
  { token: "--bg-code", name: "Code", group: "Surfaces" },
  { token: "--bg-hover", name: "Hover", group: "Surfaces" },
  { token: "--bg-selected", name: "Selected", group: "Surfaces" },
  { token: "--bg-scrim", name: "Backdrop", group: "Surfaces" },
  { token: "--text", name: "Text", group: "Text" },
  { token: "--text-muted", name: "Muted text", group: "Text" },
  { token: "--text-faint", name: "Faint text", group: "Text" },
  { token: "--accent", name: "Accent", group: "Accent" },
  { token: "--accent-strong", name: "Accent, pressed", group: "Accent" },
  { token: "--accent-soft", name: "Accent tint", group: "Accent" },
  { token: "--accent-line", name: "Accent border", group: "Accent" },
  { token: "--accent-on", name: "Text on accent", group: "Accent" },
  { token: "--bubble-user", name: "Your messages", group: "Your messages" },
  { token: "--bubble-user-text", name: "Text in your messages", group: "Your messages" },
  { token: "--border", name: "Border", group: "Lines" },
  { token: "--border-strong", name: "Strong border", group: "Lines" },
  { token: "--button-fill", name: "Button", group: "Buttons" },
  { token: "--button-fill-hover", name: "Button, hovered", group: "Buttons" },
  { token: "--button-line", name: "Button outline", group: "Buttons" },
  { token: "--bg-inverse", name: "Main buttons", group: "Buttons" },
  { token: "--text-inverse", name: "Text on main buttons", group: "Buttons" },
  { token: "--warn", name: "Needs you", group: "Status" },
  { token: "--warn-soft", name: "Needs you tint", group: "Status" },
  { token: "--warn-line", name: "Needs you border", group: "Status" },
  { token: "--danger", name: "Error", group: "Status" },
  { token: "--danger-soft", name: "Error tint", group: "Status" },
  { token: "--danger-line", name: "Error border", group: "Status" },
  { token: "--diff-add", name: "Added lines", group: "Changes" },
  { token: "--diff-del", name: "Removed lines", group: "Changes" },
  { token: "--code-comment", name: "Comments", group: "Code" },
  { token: "--code-keyword", name: "Keywords", group: "Code" },
  { token: "--code-string", name: "Strings", group: "Code" },
  { token: "--code-literal", name: "Numbers", group: "Code" },
  { token: "--code-name", name: "Names", group: "Code" },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): PaintToken => ({
    token: `--chart-${n}`,
    name: `Chart ${n}`,
    group: "Charts",
  })),
  { token: "--shadow-button", name: "Button shadow", group: "Shadows" },
  { token: "--shadow-raised", name: "Card shadow", group: "Shadows" },
  { token: "--shadow-pop", name: "Menu shadow", group: "Shadows" },
];

const BY_TOKEN = new Map(PAINT_TOKENS.map((each) => [each.token, each]));

/** The table's row for a custom property; undefined for one no theme sets. */
export const paintToken = (token: string): PaintToken | undefined =>
  BY_TOKEN.get(token as `--${string}`);

/** Each code color and the interface color it borrows while a theme sets none of its own. */
export const CODE_BORROWS: Readonly<Record<string, `--${string}`>> = {
  "--code-comment": "--text-faint",
  "--code-keyword": "--accent",
  "--code-string": "--warn",
  "--code-literal": "--danger",
  "--code-name": "--text",
};

/** A row's color in CSS: a code color the theme leaves unset shows the color it borrows. */
export const rowColor = (token: string) =>
  CODE_BORROWS[token] ? `var(${token}, var(${CODE_BORROWS[token]}))` : `var(${token})`;

/** The row each of a theme's stored colors shows as. */
const STORED: Readonly<Record<PaintRole, `--${string}`>> = {
  canvas: "--bg",
  sidebar: "--bg-rail",
  raised: "--bg-raised",
  text: "--text",
  muted: "--text-muted",
  accent: "--accent",
  message: "--bubble-user",
  warning: "--warn",
  error: "--danger",
};

/** The stored color a row shows on `side`; undefined for a row made from others. */
function storedRole(token: PaintToken, side: PaintSide): PaintRole | undefined {
  // In the neutral style your messages are the text color, not the stored message color.
  if (token.token === "--bubble-user" && side.bubbles === "neutral") return undefined;
  return (Object.keys(STORED) as PaintRole[]).find((role) => STORED[role] === token.token);
}

/** The palette a theme's base colors, Background and Accent, give: everything else worked out. */
export const workedOut = (mode: Mode, stored: Palette): Palette =>
  paletteFrom(mode, { canvas: stored.canvas, accent: stored.accent });

/** Whether the theme carries its own `role`, not the one its base colors give. */
export const setByTheme = (role: WorkedRole, stored: Palette, mode: Mode): boolean =>
  stored[role] !== workedOut(mode, stored)[role];

/**
 * The stored colors a worked-out `role` is made from. A worked-out Text it is made from is named
 * while the theme's own Text is that Text; otherwise what that Text was made from is named.
 */
function workedRows(role: WorkedRole, stored: Palette, mode: Mode): PaintRole[] {
  return workedFrom(role, stored.canvas, stored.accent).base.flatMap((from) =>
    from === "text" && setByTheme("text", stored, mode) ? workedRows("text", stored, mode) : [from],
  );
}

/** Where a color comes from, for the side and the theme shown. */
export type SourceLine =
  /** Background and Accent: the colors everything else is worked out from. */
  | { kind: "base" }
  /** Made from these rows' colors. */
  | { kind: "from"; rows: readonly PaintToken[] }
  /** Made from nothing a theme sets. */
  | { kind: "same" }
  /** A stored color, plus any other rows the painter always mixes into it. */
  | { kind: "theme"; rows: readonly PaintToken[] };

const WORDS = { base: "Base color", same: "Same in every theme", theme: "Set by this theme" };

/**
 * Where `token` comes from on `side`, for a theme whose stored colors are `stored`: as data, and as
 * the words a person reads ("From Background + Text", "Set by this theme").
 */
export function sourceLine(
  token: PaintToken,
  side: PaintSide,
  stored: Palette,
): SourceLine & { words: string } {
  const borrowed = CODE_BORROWS[token.token];
  // A code color follows the row it borrows, whatever that row is made from.
  if (borrowed) {
    const rows = [paintToken(borrowed)!];
    return { kind: "from", rows, words: `From ${rows[0]!.name}` };
  }
  const role = storedRole(token, side);
  if (role === "canvas" || role === "accent") return { kind: "base", words: WORDS.base };
  const base = paintInputs(token.token, side)!.base;
  const own = role !== undefined && setByTheme(role, stored, side.mode);
  // The theme supplies the role itself. Other inputs to its paint still count,
  // such as the Background mixed into a theme's own Cards and menus.
  const roles = own
    ? base.filter((input) => input !== role)
    : role !== undefined
      ? workedRows(role, stored, side.mode)
      : base;
  const rows = PAINT_TOKENS.filter((row) => roles.some((each) => STORED[each] === row.token));
  if (own)
    return {
      kind: "theme",
      rows,
      words: [WORDS.theme, ...rows.map((row) => row.name)].join(" + "),
    };
  if (rows.length === 0) return { kind: "same", words: WORDS.same };
  return { kind: "from", rows, words: `From ${rows.map((row) => row.name).join(" + ")}` };
}

/**
 * The stored colors that change `token` on `side` only when a contrast check fails: what it is
 * checked against, and what it is swapped for then. Kept for the checks; not said, since the editor
 * says once that text stays readable.
 */
export const readableList = (token: PaintToken, side: PaintSide): readonly PaintRole[] =>
  paintInputs(token.token, side)!.readable;
