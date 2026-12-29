/**
 * `text` with letter case ignored, each character folded only when that keeps its length, so an
 * offset in the folded text is the same offset in the text. Σ lowers to ς at a word's end and to
 * σ elsewhere, so ς folds to σ, as Unicode's case folding has it: `Σ` finds the end of `ΟΣ`.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower.replaceAll("ς", "σ");
  let out = "";
  for (const char of text) {
    const folded = char.toLowerCase();
    out += folded.length === char.length ? folded : char;
  }
  return out.replaceAll("ς", "σ");
}
