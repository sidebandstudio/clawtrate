import { editorColors } from "../editor-colors.ts";
import { PAINT_TOKENS, type PaintSide, type PaintToken } from "../paint-tokens.ts";
import { FILL_LABELS, type ThemePalette, type TokenName } from "../theme-overrides.ts";

// A surface may take a little of the accent, and ink may be derived from both
// bases. Following either path through text would light almost the entire page.
function carries(row: PaintToken, base: PaintToken) {
  if (FILL_LABELS.some(([, label]) => label === row.token)) return false;
  if (base.group === "Surfaces") return row.group === "Surfaces" || row.group === "Buttons";
  return row.group === "Accent" || row.group === "Your messages" || row.group === "Changes";
}

export function spotlightColors(
  row: PaintToken,
  advanced: boolean,
  palette: ThemePalette,
  side: PaintSide,
) {
  const colors = new Set<TokenName>([row.token]);
  if (advanced) return colors;
  const { inputs } = editorColors(palette, side);
  // An explicit pick replaces the usual recipe. Only a see-through pick
  // still has an input, the fill the painter puts underneath it.
  const links = PAINT_TOKENS.filter(
    (each) => palette.tokens?.[each.token] || carries(each, row),
  ).map((each) => ({ token: each.token, from: inputs(each) }));
  // Set iteration visits new members, including colors made from other derived colors.
  for (const color of colors)
    for (const { token, from } of links) if (from.includes(color)) colors.add(token);
  return colors;
}
