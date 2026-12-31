// The pointers in the app are drawn by make-cursors.ts and compiled by the computer driver's own
// tool, which no test runs. These check what is drawn, and the compiled file of every bot colour.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { AVATAR_ALL_COLOR_NAMES } from "../../../packages/core/src/avatar.ts";
import { expect, it } from "vitest";
import {
  CURSOR_ACTIONS,
  CURSOR_COLORS,
  CURSOR_TIP,
  cursorAnimation,
  cursorId,
  CURSORS_PATH,
  type CursorColor,
  type CursorMotion,
} from "../src/make-cursors.ts";

/** What the driver reads: a short header comes before the compressed part. */
function compiled(color: CursorColor): Buffer {
  const file = readFileSync(join(CURSORS_PATH, `${cursorId(color)}.cua-theme`));
  return zstdDecompressSync(file.subarray(file.indexOf(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]))));
}

type Layer = {
  nm: string;
  ks: Record<string, { a: number }>;
  shapes: { ks?: { k: { v: number[][] } }; c?: unknown }[];
};
const layers = (motion: CursorMotion, color: CursorColor) =>
  cursorAnimation(motion, color).layers as unknown as Layer[];
const moves = (layer: Layer) => Object.values(layer.ks).some(({ a }) => a === 1);
const MOTIONS = [...new Set(Object.values(CURSOR_ACTIONS))];

it("#6450: the Mac app has a pointer for every bot colour and mint, with all twelve actions", () => {
  expect([...CURSOR_COLORS].sort()).toEqual(["mint", ...AVATAR_ALL_COLOR_NAMES].sort());
  const files = CURSOR_COLORS.map((color) => `${cursorId(color)}.cua-theme`);
  expect(readdirSync(CURSORS_PATH).sort()).toEqual(files.sort());
  expect(Object.keys(CURSOR_ACTIONS)).toHaveLength(12);
  for (const color of CURSOR_COLORS) {
    const text = compiled(color).toString("latin1");
    for (const word of [cursorId(color), ...Object.keys(CURSOR_ACTIONS)])
      expect(text, color).toContain(word);
  }
});

it("#6450: a press lands exactly at the arrow's tip in every colour, and the arrow never moves", () => {
  for (const color of CURSOR_COLORS) {
    for (const motion of MOTIONS) {
      const arrow = layers(motion, color).filter(({ nm }) => nm === "pointer");
      // Its two edges, and the arrow itself in front of everything.
      expect(arrow).toHaveLength(3);
      expect(layers(motion, color)[0]).toEqual(arrow[0]);
      for (const layer of arrow) {
        expect(moves(layer), `${color}, ${motion}`).toBe(false);
        const points = layer.shapes[0]!.ks!.k.v;
        expect(points[0]).toEqual(CURSOR_TIP);
        // No other point of the arrow is as far up or as far left.
        for (const [x, y] of points.slice(1)) {
          expect(x).toBeGreaterThan(CURSOR_TIP[0]);
          expect(y).toBeGreaterThan(CURSOR_TIP[1]);
        }
      }
    }
    // In the compiled file the spot comes right after the profile's name and a hash of 32 bytes.
    const profile = Buffer.from("cua-driver-actions-v2");
    const file = compiled(color);
    const spot = file.indexOf(profile) + profile.length + 32;
    expect([...file.subarray(spot, spot + 2)], color).toEqual(CURSOR_TIP);
  }
});

it("#6450: every colour is the same drawing, and at work both of the Clawling's arms move", () => {
  // Everything but the paint.
  const drawn = (all: Layer[]) =>
    all.map(({ shapes, ...rest }) => ({ ...rest, shapes: shapes.map((s) => ({ ...s, c: 0 })) }));
  for (const motion of MOTIONS) {
    const mint = drawn(layers(motion, "mint"));
    for (const color of CURSOR_COLORS) expect(drawn(layers(motion, color))).toEqual(mint);
  }
  const working = layers("work", "mint").filter(moves);
  // Each arm is a line and a claw, once in its colour and once for each edge.
  expect(working).toHaveLength(12);
  expect(new Set(working.map(({ nm }) => nm))).toEqual(new Set(["arm", "claw"]));
});
