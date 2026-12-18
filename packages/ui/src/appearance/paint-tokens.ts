// Every color a theme sets: the tokens `themeTokens` (paint.ts) gives a value, each with the name a
// person reads, the group it is shown in, and the palette roles it is worked out from on the side
// being shown: the appearance and the message style in use. A token no role moves on that side
// says "Same in every theme". Whether a value has an opacity is the value's own: the editor shows
// one as a color and an opacity, never as eight-digit hex. Tests hold this table to exactly
// `themeTokens`' keys, and each line to what changing one palette role at a time changes in
// `themeTokens` (colour-literals.test.ts). Words a person reads say "color".

import type { Mode, Palette } from "./colour.ts";
import type { Bubbles } from "./paint.ts";

export type PaintGroup =
  | "Surfaces"
  | "Text"
  | "Accent"
  | "Your messages"
  | "Lines"
  | "Buttons"
  | "Status"
  | "Changes"
  | "Charts"
  | "Shadows";

/** The palette roles a token is worked out from (`Palette`, colour.ts). */
export type PaintRole = Exclude<keyof Palette, "second">;

/** The side being shown: the appearance, and the style of your messages (`themeTokens`). */
export type PaintSide = { mode: Mode; bubbles: Bubbles };

export type PaintToken = {
  /** The custom property the app paints with. */
  token: `--${string}`;
  /** The name a person reads. */
  name: string;
  group: PaintGroup;
  /** The palette roles its value is worked out from; none when no role moves it. */
  from: readonly PaintRole[];
  /**
   * Where one side differs: in one appearance, or with your messages in the neutral style. The
   * neutral style is read first.
   */
  on?: Partial<Record<Mode | "neutral", readonly PaintRole[]>>;
};

/** Each palette role as a person reads it, in "From Background". */
export const ROLE_NAMES: Readonly<Record<PaintRole, string>> = {
  canvas: "Background",
  sidebar: "Sidebar",
  raised: "Raised",
  text: "Text",
  muted: "Muted",
  accent: "Accent",
  message: "Your messages",
  warning: "Warning",
  error: "Error",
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
  "Charts",
  "Shadows",
];

const same = { from: [] } as const;

/** The table, by group, in the order the editor shows it. */
export const PAINT_TOKENS: readonly PaintToken[] = [
  { token: "--bg", name: "Background", group: "Surfaces", from: ["canvas"] },
  { token: "--bg-pane", name: "Chat and side panel", group: "Surfaces", from: ["canvas"] },
  { token: "--bg-rail", name: "Sidebar", group: "Surfaces", from: ["sidebar"] },
  { token: "--bg-raised", name: "Cards and menus", group: "Surfaces", from: ["canvas", "raised"] },
  { token: "--bg-bubble", name: "Bot messages", group: "Surfaces", from: ["canvas"] },
  { token: "--bg-inset", name: "Fields", group: "Surfaces", from: ["canvas"] },
  { token: "--bg-code", name: "Code", group: "Surfaces", ...same },
  { token: "--bg-hover", name: "Hover", group: "Surfaces", ...same },
  { token: "--bg-selected", name: "Selected", group: "Surfaces", ...same },
  { token: "--bg-scrim", name: "Backdrop", group: "Surfaces", from: ["text"] },
  { token: "--text", name: "Text", group: "Text", from: ["text"] },
  { token: "--text-muted", name: "Muted text", group: "Text", from: ["muted"] },
  { token: "--text-faint", name: "Faint text", group: "Text", from: ["muted"] },
  { token: "--accent", name: "Accent", group: "Accent", from: ["accent"] },
  { token: "--accent-strong", name: "Accent, pressed", group: "Accent", from: ["accent"] },
  { token: "--accent-soft", name: "Accent tint", group: "Accent", from: ["accent"] },
  { token: "--accent-line", name: "Accent border", group: "Accent", from: ["accent"] },
  { token: "--accent-on", name: "Text on accent", group: "Accent", from: ["accent", "canvas"] },
  {
    token: "--bubble-user",
    name: "Your messages",
    group: "Your messages",
    // The accent when the message color is too near the background; the text in the neutral style.
    from: ["message", "accent"],
    on: { neutral: ["text"] },
  },
  {
    token: "--bubble-user-text",
    name: "Text in your messages",
    group: "Your messages",
    from: ["message"],
    on: { neutral: ["canvas"] },
  },
  { token: "--border", name: "Border", group: "Lines", ...same },
  { token: "--border-strong", name: "Strong border", group: "Lines", ...same },
  { token: "--button-fill", name: "Button", group: "Buttons", from: ["canvas", "text"] },
  {
    token: "--button-fill-hover",
    name: "Button, hovered",
    group: "Buttons",
    from: ["canvas", "text"],
  },
  { token: "--button-line", name: "Button outline", group: "Buttons", ...same },
  { token: "--bg-inverse", name: "Main buttons", group: "Buttons", from: ["text"] },
  {
    token: "--text-inverse",
    name: "Text on main buttons",
    group: "Buttons",
    from: ["canvas"],
  },
  { token: "--warn", name: "Needs you", group: "Status", from: ["warning"] },
  { token: "--warn-soft", name: "Needs you tint", group: "Status", from: ["warning"] },
  { token: "--warn-line", name: "Needs you border", group: "Status", from: ["warning"] },
  { token: "--danger", name: "Error", group: "Status", from: ["error"] },
  { token: "--danger-soft", name: "Error tint", group: "Status", from: ["error"] },
  { token: "--danger-line", name: "Error border", group: "Status", from: ["error"] },
  { token: "--diff-add", name: "Added lines", group: "Changes", from: ["accent"] },
  { token: "--diff-del", name: "Removed lines", group: "Changes", from: ["error"] },
  // Each chart series keeps its hue in every theme, made readable on the background.
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): PaintToken => ({
    token: `--chart-${n}`,
    name: `Chart ${n}`,
    group: "Charts",
    from: ["canvas"],
  })),
  // In light, mixed from the text so a shadow keeps its hue; black in dark.
  ...(
    [
      ["--shadow-button", "Button shadow"],
      ["--shadow-raised", "Card shadow"],
      ["--shadow-pop", "Menu shadow"],
    ] as const
  ).map(([token, name]): PaintToken => ({
    token,
    name,
    group: "Shadows",
    from: ["text"],
    on: { dark: [] },
  })),
];

const BY_TOKEN = new Map(PAINT_TOKENS.map((each) => [each.token, each]));

/** The table's row for a custom property; undefined for one no theme sets. */
export const paintToken = (token: string): PaintToken | undefined =>
  BY_TOKEN.get(token as `--${string}`);

/** The palette roles a token is worked out from on `side`. */
export const rolesOn = (token: PaintToken, side: PaintSide): readonly PaintRole[] =>
  (side.bubbles === "neutral" ? token.on?.neutral : undefined) ??
  token.on?.[side.mode] ??
  token.from;

/**
 * Where a token's value comes from on `side`, as a person reads it: "From Background", "Same in
 * every theme".
 */
export function fromWords(token: PaintToken, side: PaintSide): string {
  const roles = rolesOn(token, side);
  if (roles.length === 0) return "Same in every theme";
  return `From ${roles.map((role) => ROLE_NAMES[role]).join(" and ")}`;
}
