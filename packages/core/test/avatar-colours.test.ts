// The six colours a creature can only be chosen in: black, white, grey, teal, navy, magenta.
import { describe, expect, it } from "vitest";
import {
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_COLOR_NAMES,
  AVATAR_COLORS,
  AVATAR_EDGE,
  AVATAR_INK,
  AVATAR_INK_ON_BLACK,
  AVATAR_PNG_KEYWORD,
  AVATAR_PNG_KEYWORD_V2,
  AVATAR_PNG_KEYWORD_V3,
  AVATAR_TRIM_DEFAULT,
  avatarScene,
  avatarVariation,
  choiceFromPicture,
  decodeAvatarChoice,
  defaultAvatar,
  encodeAvatarChoice,
  isGuardedColor,
  pictureWithChoice,
  readPicture,
  type AvatarChoice,
  type AvatarColor,
  type AvatarShape,
} from "../src/avatar.ts";
import { readPicture as readPicture300 } from "./avatar-reader-300.ts";

const SIX = ["black", "white", "grey", "teal", "navy", "magenta"] as const;

/** A real 2×2 PNG: its IHDR, IDAT and IEND chunks. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesOf(url: string): number[] {
  const out: number[] = [];
  let [bits, value] = [0, 0];
  for (const char of url.slice(url.indexOf(",") + 1).replace(/=+$/, "")) {
    value = ((value << 6) | B64.indexOf(char)) & 0xffffff;
    bits += 6;
    if (bits >= 8) out.push((value >> (bits -= 8)) & 255);
  }
  return out;
}

function urlOf(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63]! : "=";
    out += i + 2 < bytes.length ? B64[n & 63]! : "=";
  }
  return `data:image/png;base64,${out}`;
}

const u32 = (bytes: number[], at: number) =>
  ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (bytes: number[]) => String.fromCharCode(...bytes);

function crc32(bytes: number[]): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The text of every tEXt chunk in a PNG data URL. */
function texts(url: string): string[] {
  const bytes = bytesOf(url);
  const out: string[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = u32(bytes, at);
    if (ascii(bytes.slice(at + 4, at + 8)) === "tEXt")
      out.push(ascii(bytes.slice(at + 8, at + 8 + length)));
    at += 12 + length;
  }
  return out;
}

/** The PNG with one tEXt chunk, `keyword\0text`, right after its header. */
function tagged(keyword: string, text: string): string {
  const bytes = bytesOf(PNG);
  const body = [...`tEXt${keyword}\0${text}`].map((char) => char.charCodeAt(0));
  const chunk = [...be32(body.length - 4), ...body, ...be32(crc32(body))];
  return urlOf([...bytes.slice(0, 33), ...chunk, ...bytes.slice(33)]);
}

const clawling = (color: AvatarColor): AvatarChoice => ({
  family: "clawling",
  body: "dome",
  eyes: "pair",
  claws: "even",
  color,
});

describe("the six chosen colours", () => {
  it("are offered after the eight, which stay in their order", () => {
    expect(AVATAR_ALL_COLOR_NAMES).toEqual([
      ...["green", "blue", "orchid", "violet", "yellow", "pink", "sky", "lime"],
      ...SIX,
    ]);
    expect(AVATAR_COLOR_NAMES).toEqual(AVATAR_ALL_COLOR_NAMES.slice(0, 8));
  });

  it("move no bot nobody chose for: each id's colour is the one it had with eight", () => {
    const before = {
      atlas: "orchid",
      juniper: "green",
      wren: "green",
      otto: "sky",
      marlow: "orchid",
      main: "blue",
      ops: "orchid",
      research: "pink",
      "bot-1": "blue",
      "bot-2": "yellow",
      "bot-3": "lime",
      "bot-4": "sky",
      scout: "blue",
      ember: "sky",
      pixel: "violet",
      quill: "pink",
    };
    for (const [id, color] of Object.entries(before)) expect(defaultAvatar(id).color).toBe(color);
  });

  it("each round-trip through the text form and the picture, as body and as trim", () => {
    for (const color of SIX)
      for (const choice of [
        clawling(color),
        {
          family: "shellfolk",
          shell: "spotted",
          color,
          neck: "bowtie",
          trim: AVATAR_TRIM_DEFAULT[color],
        },
        { ...clawling("green"), head: "beret", trim: color },
        {
          family: "lantern",
          body: "box",
          lure: "wave",
          eyes: "one",
          color,
          face: "shades",
          trim: color === "white" ? "black" : "white",
        },
      ] as AvatarChoice[]) {
        expect(decodeAvatarChoice(encodeAvatarChoice(choice))).toEqual(choice);
        const picture = pictureWithChoice(PNG, choice)!;
        expect(choiceFromPicture(picture)).toEqual(choice);
        expect(texts(picture)).toEqual([`${AVATAR_PNG_KEYWORD_V3}\0${encodeAvatarChoice(choice)}`]);
      }
  });

  it("show an older build the still picture, never another creature", () => {
    for (const color of SIX) {
      const picture = pictureWithChoice(PNG, clawling(color))!;
      // #300's reader sees no tag of its own, so shows the picture as it is.
      expect(readPicture300(picture)).toEqual({ kind: "plain" });
      // #387's reader claims `clawtrate-avatar\0` and anything starting `clawtrate-avatar-v2`.
      for (const text of texts(picture)) {
        expect(text.startsWith(`${AVATAR_PNG_KEYWORD}\0`)).toBe(false);
        expect(text.startsWith(AVATAR_PNG_KEYWORD_V2)).toBe(false);
      }
      // Under the old keywords the colour would be refused, and the bot drawn as its id's Clawling.
      const v1 = tagged(AVATAR_PNG_KEYWORD, encodeAvatarChoice(clawling(color)));
      expect(readPicture300(v1)).toEqual({ kind: "invalid" });
      // This build reads a choice only under the keyword it writes it under.
      expect(readPicture(v1)).toEqual({ kind: "invalid" });
      const worn = { ...clawling(color), head: "beanie" } as AvatarChoice;
      expect(readPicture(tagged(AVATAR_PNG_KEYWORD_V2, encodeAvatarChoice(worn)))).toEqual({
        kind: "invalid",
      });
    }
    // The eight are written as before.
    expect(texts(pictureWithChoice(PNG, clawling("blue"))!)[0]).toMatch(/^clawtrate-avatar\0v=1&/);
    // A crown alone is written in the default trim, one of the eight, whatever trim was named.
    const crowned = { ...clawling("blue"), head: "crown", trim: "black" } as AvatarChoice;
    expect(texts(pictureWithChoice(PNG, crowned)!)[0]).toMatch(/^clawtrate-avatar-v2\0/);
    // An unknown name is refused anywhere, so an older build falls back to the picture.
    expect(
      decodeAvatarChoice("v=1&family=clawling&body=dome&eyes=pair&claws=even&color=red"),
    ).toBeNull();
    expect(
      readPicture(tagged(AVATAR_PNG_KEYWORD_V3, "v=1&family=shellfolk&shell=dome&color=red")),
    ).toEqual({
      kind: "invalid",
    });
  });

  it("are outside the palette guard, and none comes near the app's red or orange", () => {
    const hue = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => c / 255) as [
        number,
        number,
        number,
      ];
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return { h: h * 60, chroma: d };
    };
    for (const color of SIX) {
      const hex = AVATAR_COLORS[color];
      expect(isGuardedColor(hex), color).toBe(false);
      const { h, chroma } = hue(hex);
      // Black, white and grey have next to no hue; the others stay 25° clear of 345°–38°.
      if (chroma > 0.1) expect(h > 38 + 25 && h < 345 - 25, color).toBe(true);
    }
  });

  it("each get a trim of the first eight that reads on the body", () => {
    const luminance = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      return [n >> 16, (n >> 8) & 255, n & 255]
        .map((v) => v / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
    };
    for (const color of SIX) {
      const trim = AVATAR_TRIM_DEFAULT[color];
      expect(AVATAR_COLOR_NAMES).toContain(trim);
      const [hi, lo] = [luminance(AVATAR_COLORS[color]), luminance(AVATAR_COLORS[trim])].sort(
        (a, b) => b - a,
      ) as [number, number];
      expect((hi + 0.05) / (lo + 0.05), `${trim} on ${color}`).toBeGreaterThanOrEqual(1.5);
    }
  });

  it("draw black and white with an edge under them, and black's mouth in a light ink", () => {
    const paints = (shape: AvatarShape, part: string): string[] =>
      shape.part === part
        ? ([shape.fill, shape.stroke].filter((paint) => paint && paint !== "none") as string[])
        : shape.kind === "group"
          ? shape.children.flatMap((child) => paints(child, part))
          : [];
    for (const color of AVATAR_ALL_COLOR_NAMES) {
      const { root } = avatarScene(clawling(color), "idle", avatarVariation("atlas"));
      // The first thing the body draws, inside its fit (`avatarScene`).
      const [body] = root.children as [AvatarShape & { kind: "group" }];
      const edge = (body.children[0] as AvatarShape & { kind: "group" }).children[0]!;
      if (color === "black" || color === "white") {
        expect(edge.part, color).toBe("edge");
        const under: string[] = [];
        const walk = (shape: AvatarShape): void => {
          for (const paint of [shape.fill, shape.stroke])
            if (paint && paint !== "none") under.push(paint);
          if (shape.kind === "group") shape.children.forEach(walk);
        };
        walk(edge);
        expect(new Set(under), color).toEqual(new Set([AVATAR_EDGE[color]]));
      } else expect(edge.part, color).not.toBe("edge");
      expect(paints(root, "mouth"), color).toEqual([
        color === "black" ? AVATAR_INK_ON_BLACK : AVATAR_INK,
      ]);
    }
  });
});
