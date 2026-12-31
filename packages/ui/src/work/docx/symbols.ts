// Characters a Word document takes from a symbol font (Insert → Symbol, and the arrows and faces
// AutoCorrect makes): each is a place in that font, not a character, so it is drawn as the
// character it looks like.

/** Adobe's Symbol font from 0x20 to 0x7E, and from 0xA0 to 0xFE. */
const SYMBOL_LOW =
  " !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼";
const SYMBOL_HIGH =
  "€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪\uFFFD〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭";

const wingdings = (places: Record<number, string>) =>
  new Map(
    Object.entries(places).flatMap(([from, drawn]) =>
      [...drawn].map((char, at) => [Number(from) + at, char] as const),
    ),
  );
const FONTS = new Map([
  [
    "wingdings",
    wingdings({
      0x43: "👍👎☜☞☝☟",
      0x4a: "☺😐☹",
      0x6c: "●",
      0x6e: "■□",
      0x71: "❑❒",
      0x74: "♦◆❖",
      0x78: "⌧",
      0x81: "①②③④⑤⑥⑦⑧⑨⑩",
      0x8c: "❶❷❸❹❺❻❼❽❾❿",
      0x9e: "·•",
      0xa7: "▪☐",
      0xab: "★",
      0xd8: "➢",
      0xdf: "←→↑↓↖↗↙↘←→↑↓",
      0xef: "⇦⇨⇧⇩",
      0xfb: "✗✓☒☑",
    }),
  ],
  ["wingdings 2", wingdings({ 0x4f: "✗✓☒☑☒☒", 0xa3: "☐" })],
]);

/** The character `font`'s place `char` (hexadecimal) looks like; null for one not known here. */
export function symbolOf(font: string, char: string): string | null {
  const code = /^[\da-f]{1,4}$/i.test(char) ? Number.parseInt(char, 16) : 0;
  const name = font.toLowerCase();
  // A symbol font's places are kept from U+F000 up, or as they are.
  const place = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code;
  if (name === "symbol") {
    const drawn = place >= 0xa0 ? SYMBOL_HIGH[place - 0xa0] : SYMBOL_LOW[place - 0x20];
    return drawn === "\uFFFD" ? null : (drawn ?? null);
  }
  const drawn = FONTS.get(name);
  if (drawn) return drawn.get(place) ?? null;
  // Any other font's place is its character, unless it is one only that font has.
  const own =
    /^(?:webdings|wingdings|zapf|marlett)/.test(name) || (code >= 0xd800 && code < 0xf900);
  return own || code < 0x20 ? null : String.fromCharCode(code);
}
