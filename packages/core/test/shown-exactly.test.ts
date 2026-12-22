import { describe, expect, it } from "vitest";
import { firstUnseen, shownExactly } from "../src/approvals.ts";

describe("#4168: a bot's text shown exactly as it will be sent", () => {
  it("#4168: keeps line breaks, tabs, joined writing and every visible character as they are", () => {
    const text = "Water the beds.\n\tThen the pots, 👩‍🌾, क्‌ष and [U+202E] as typed.";
    expect(shownExactly(text)).toBe(text);
    expect(firstUnseen(text)).toBeUndefined();
  });

  it("#4168: writes each character that would not show, or would reorder the text, as its code", () => {
    const text = "a\u202Eb\u2066c\u200Bd\u0007e\u2028f\u00ADg\u{E0041}h\r";
    expect(shownExactly(text)).toBe(
      "a[U+202E]b[U+2066]c[U+200B]d[U+0007]e[U+2028]f[U+00AD]g[U+E0041]h[U+000D]",
    );
    expect(firstUnseen(text)).toBe("[U+202E]");
  });

  it("#4168: writes a character that leaves nothing, or a blank, in its place as its code", () => {
    for (const [char, code] of [
      ["\u034F", "[U+034F]"],
      ["\u115F", "[U+115F]"],
      ["\u17B4", "[U+17B4]"],
      ["\u2065", "[U+2065]"],
      ["\u2800", "[U+2800]"],
      ["\u3164", "[U+3164]"],
      ["\uFFA0", "[U+FFA0]"],
      ["\uFFF0", "[U+FFF0]"],
      ["\u{E0001}", "[U+E0001]"],
      ["\u{E0FFF}", "[U+E0FFF]"],
    ] as const) {
      expect(shownExactly(`a${char}b`)).toBe(`a${code}b`);
      expect(firstUnseen(`a${char}b`)).toBe(code);
    }
  });

  it("#4168: keeps a selector only after a character that has more than one form", () => {
    for (const [text, shown] of [
      ["\u2764\uFE0F and \u2764\uFE0E", "\u2764\uFE0F and \u2764\uFE0E"],
      ["1\uFE0F\u20E3", "1\uFE0F\u20E3"],
      ["\u845B\u{E0100}", "\u845B\u{E0100}"],
      ["\u1820\u180B", "\u1820\u180B"],
      ["\u2764\uFE0F\uFE0F", "\u2764\uFE0F[U+FE0F]"],
      ["\u845B\u{E0100}\u{E0101}", "\u845B\u{E0100}[U+E0101]"],
      ["\u1820\u180B\u180C", "\u1820\u180B[U+180C]"],
      ["a\uFE0Fb", "a[U+FE0F]b"],
      ["a\u{E0100}b", "a[U+E0100]b"],
      ["a\u180Bb", "a[U+180B]b"],
      ["\u2764\u{E0100}", "\u2764[U+E0100]"],
      ["\u05D0\uFE0F", "\u05D0[U+FE0F]"],
      ["\uFE0Fa", "[U+FE0F]a"],
      ["a \uFE0Fb", "a [U+FE0F]b"],
    ] as const) {
      expect(shownExactly(text)).toBe(shown);
      expect(firstUnseen(text)).toBe(/\[U\+[0-9A-F]+\]/u.exec(shown)?.[0]);
    }
  });

  it("#4168: keeps a joiner only between two emoji, or after a letter of a script that joins", () => {
    for (const [text, shown] of [
      ["\u{1F469}\u200D\u{1F33E}", "\u{1F469}\u200D\u{1F33E}"],
      ["\u0645\u06CC\u200C\u0634", "\u0645\u06CC\u200C\u0634"],
      ["\u0647\u0654\u200C\u0645", "\u0647\u0654\u200C\u0645"],
      ["\u0915\u094D\u200D\u0937", "\u0915\u094D\u200D\u0937"],
      ["a\u200Db", "a[U+200D]b"],
      ["a\u200Cb", "a[U+200C]b"],
      ["1\u200D2", "1[U+200D]2"],
      ["\u05D0\u200D\u05D1", "\u05D0[U+200D]\u05D1"],
      ["\u4E00\u200D\u4E01", "\u4E00[U+200D]\u4E01"],
      ["\u{1F469}\u200Dx", "\u{1F469}[U+200D]x"],
      ["\u{1F469}\u200C\u{1F33E}", "\u{1F469}[U+200C]\u{1F33E}"],
      ["\u{1F469}\u200D\u200D\u{1F33E}", "\u{1F469}[U+200D][U+200D]\u{1F33E}"],
      ["\u0645\u200C\u200C\u0634", "\u0645\u200C[U+200C]\u0634"],
      ["\u060C\u200C\u0634", "\u060C[U+200C]\u0634"],
      ["\u200Da", "[U+200D]a"],
    ] as const) {
      expect(shownExactly(text)).toBe(shown);
      expect(firstUnseen(text)).toBe(/\[U\+[0-9A-F]+\]/u.exec(shown)?.[0]);
    }
  });

  it("#4168: keeps a Windows line end as one line break, and writes a return on its own as its code", () => {
    expect(shownExactly("One\r\nTwo\r\n\r\nThree")).toBe("One\r\nTwo\r\n\r\nThree");
    expect(firstUnseen("One\r\nTwo")).toBeUndefined();
    expect(shownExactly("One\rTwo\r\r\n")).toBe("One[U+000D]Two[U+000D]\r\n");
  });

  it("#4168: keeps a whole flag, and writes tag characters anywhere else as their codes", () => {
    const tags = (letters: string) =>
      Array.from(letters, (letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join(
        "",
      );
    for (const place of ["gbeng", "gbsct", "gbwls"]) {
      const flag = `\u{1F3F4}${tags(place)}\u{E007F}`;
      expect(shownExactly(`To ${flag}!`)).toBe(`To ${flag}!`);
    }
    expect(shownExactly(`\u{1F3F4}${tags("hi")}\u{E007F}`)).toBe(
      "\u{1F3F4}[U+E0068][U+E0069][U+E007F]",
    );
    expect(shownExactly(`\u{1F3F4}${tags("gb")}`)).toBe("\u{1F3F4}[U+E0067][U+E0062]");
  });

  it("#4168: leaves ordinary writing in any script, and emoji, as they are", () => {
    for (const text of [
      "می‌خواهم کتاب‌ها را ببینم.",
      "क्‍ष और हिन्दी में एक वाक्य।",
      "שָׁלוֹם, המים עלו ב־12:30.",
      "\u0600\u0661\u0662 و\u06DD\u0663",
      "ᠮᠣᠩᠭᠣᠯ ᠪᠢ\u180Bᠴᠢᠭ",
      "বাংলা ভাষা, தமிழ், ശ്രീ, ශ්\u200Dරී",
      "👩‍🌾 👨‍👩‍👧‍👦 👩🏽‍🚀 👨‍🦰 🧑🏽‍🤝‍🧑🏿 🏳️‍⚧️ 🏳️‍🌈 🏴‍☠️ 👁️‍🗨️",
      "❤️ ❤️‍🔥 ♥︎ 1️⃣",
      "🏴󠁧󠁢󠁳󠁣󠁴󠁿",
      "Straße, café, naïve, 한국어, 日本語.",
    ]) {
      expect(shownExactly(text)).toBe(text);
      expect(firstUnseen(text)).toBeUndefined();
    }
  });
});
