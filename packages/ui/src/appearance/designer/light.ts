// The light behind the theme designer's header: a folded loop of fibres drawn on a canvas, in six
// colours taken from a theme. Drawing is a pure function of the moment, the colours and the run's
// seed, so a still frame is the same frame every time. Nothing here starts or stops a frame loop.

import type { Mode } from "../colour.ts";
import { luminanceOf, mix, shifted } from "../colour.ts";
import type { DesignedTheme, ThemeColours } from "./host.ts";

/** The colours one frame of the light is drawn in, each `#rrggbb`. */
export type LightColours = {
  ground: string;
  lip: string;
  first: string;
  second: string;
  third: string;
  light: string;
};

/** The shortest time, in seconds of the light's own clock, that a run lasts once an answer is in. */
export const REVEAL_SECONDS = 3.35;
/** How long the light lingers after the answer, in seconds, when the run is already longer. */
export const REVEAL_AFTER_SECONDS = 1.28;
/** How long the light takes to move from one set of colours to the next, in seconds. */
export const SHIFT_SECONDS = 0.83;
/** The seed of the still light's fold, the same for every theme. */
export const STILL_SEED = 0.083;
/** The moment of the loop a still light shows. */
export const STILL_MOMENT = 1.08;

const TAU = Math.PI * 2;
const { sin, cos } = Math;
const bound = (n: number) => Math.min(1, Math.max(0, n));

/** Smoothstep: 0 below 0, 1 above 1, an even S between. */
export const ease = (n: number) => {
  const t = bound(n);
  return t * t * (3 - 2 * t);
};

/** A small seeded random (mulberry32): the same seed gives the same numbers, from 0 to 1. */
export function seeded(seed: number): () => number {
  let n = seed | 0;
  return () => {
    n = (n + 0x6d2b79f5) | 0;
    let x = Math.imul(n ^ (n >>> 15), 1 | n);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** A dark colour lifted toward white, so it still glows on the light's dark ground. */
const luminous = (color: string) =>
  luminanceOf(color) < 0.115 ? mix(color, "#ffffff", 0.28) : color;

/** The light in a theme's six colours for one appearance. */
export function themeLight(six: ThemeColours): LightColours {
  return {
    ground: mix("#060913", six.background, 0.13),
    lip: luminous(six.accent),
    first: luminous(six.secondary),
    second: luminous(six.messages),
    third: luminous(mix(six.accent, six.sidebar, 0.34)),
    light: mix(six.text, "#ffffff", 0.68),
  };
}

/** The light before any answer: what a new theme starts from. */
export function startingLight(): LightColours {
  const first = shifted("#78e7e1", 0, 1.25, 0);
  const second = shifted(first, 0.045, 1.08, 89);
  const third = shifted(first, -0.075, 1.25, -115);
  return {
    ground: mix("#060812", first, 0.045),
    first: luminous(first),
    second: luminous(second),
    third: luminous(third),
    lip: luminous(mix(first, second, 0.26)),
    light: mix("#ffffff", first, 0.26),
  };
}

/** `from` moved `amount` of the way to `to`, each colour in sRGB. */
export function blend(from: LightColours, to: LightColours, amount: number): LightColours {
  if (amount < 0.001) return from;
  if (amount > 0.999) return to;
  return {
    ground: mix(from.ground, to.ground, amount),
    lip: mix(from.lip, to.lip, amount),
    first: mix(from.first, to.first, amount),
    second: mix(from.second, to.second, amount),
    third: mix(from.third, to.third, amount),
    light: mix(from.light, to.light, amount),
  };
}

/** A theme's six swatches for one appearance, in the order the header shows them. */
export function swatchesOf(theme: DesignedTheme, mode: Mode): string[] {
  const six = theme[mode];
  return [six.background, six.sidebar, six.secondary, six.accent, six.messages, six.text];
}

const POINTS = 100;
const UNIT = Array.from({ length: POINTS + 1 }, (_, i) => {
  const u = (TAU * i) / POINTS;
  return { u, x: cos(u), y: sin(u), c2: cos(2 * u), s2: sin(2 * u), s3: sin(3 * u) };
});
const random = seeded(6243);
const SPARKS = Array.from({ length: 116 }, () => ({
  x: random(),
  y: random(),
  z: 0.1 + random(),
  life: random(),
  phase: TAU * random(),
  speed: 0.27 + random() * 0.9,
}));
const spine = new Float32Array((POINTS + 1) * 2);
const across = new Float32Array((POINTS + 1) * 2);
const depth = new Float32Array((POINTS + 1) * 2);

/**
 * One frame of the light at moment `t` (seconds) on a canvas `w` by `h` pixels. `calm` draws fewer
 * fibres, for a slow machine. `seed` (0 to 1) picks the run's fold and phase; `px` and `py` (-1 to
 * 1) lean it toward the pointer; `pulse` (0 to 1) swells it as new colours arrive.
 */
export function drawLight(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  c: LightColours,
  calm = false,
  seed = 0,
  px = 0,
  py = 0,
  pulse = 0,
): void {
  // The run's motion is chosen once, from its seed; never at random inside a frame.
  const phase = TAU * seed;
  const swirl = sin(phase * 3.1);
  const fold = seed < 0.34 ? 2 : seed < 0.72 ? 3 : 4;
  t = t * (0.84 + 0.16 * cos(phase)) + phase * 2.4;
  const W = (w / h) * 200;
  const H = 200;
  const small = W < 525;
  g.setTransform(h / 200, 0, 0, h / 200, 0, 0);
  g.globalCompositeOperation = "source-over";
  g.globalAlpha = 1;
  g.fillStyle = c.ground;
  g.fillRect(0, 0, W, H);
  const center = W * (small ? 0.713 : 0.681) + px * Math.min(37, W * 0.066);
  const cy = 99 + 4 * sin(0.96 * t) + py * 15;
  const width = Math.min(W * 0.53, 434);
  const squish = 0.5 - 0.5 * cos(t * 1.87 + phase);
  const wave = sin(0.74 * t);
  const lobe = cos(1.36 * t);
  const sx = Math.min(170, width * (0.251 + 0.104 * squish + 0.035 * pulse));
  const sy = 56 + 10 * cos(t * 1.96 + phase) + 6 * pulse;
  g.globalCompositeOperation = "lighter";

  const glow = (x: number, y: number, rx: number, ry: number, color: string, alpha: number) => {
    g.save();
    g.translate(x, y);
    g.scale(rx, ry);
    const fill = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    fill.addColorStop(0, color);
    fill.addColorStop(0.4, `${color}70`);
    fill.addColorStop(1, `${color}00`);
    g.fillStyle = fill;
    g.globalAlpha = alpha;
    g.fillRect(-1, -1, 2, 2);
    g.restore();
  };
  glow(center - sx * 0.5, cy - 6, sx * 2.7, 171, c.third, 0.17);
  glow(center + sx * 0.6, cy + 6, sx * 2.6, 165, c.first, 0.17);
  glow(
    center + sx * cos(t * 1.8) * 0.52,
    cy + 15 * sin(t * 2.4),
    sx,
    76,
    c.lip,
    0.13 + 0.17 * pulse,
  );
  if (pulse > 0.015) glow(center, cy, sx * 1.9, sy * 1.65, c.second, 0.18 * pulse);

  const ink = g.createLinearGradient(center - width * 0.7, 0, center + width * 0.7, 0);
  const limit = 0.48 + 0.146 * sin(t * 1.29) + px * 0.044;
  ink.addColorStop(0, `${c.third}00`);
  ink.addColorStop(0.2, c.third);
  ink.addColorStop(limit - 0.05, c.first);
  ink.addColorStop(limit + 0.08, c.lip);
  ink.addColorStop(0.81, c.second);
  ink.addColorStop(1, `${c.first}00`);
  // A slower current carries the outer edge beyond the loop.
  g.lineCap = "round";
  g.lineJoin = "round";
  const left = center - width * 1.32;
  const right = center + width * 1.32;
  for (let i = 0; i < 22; i++) {
    const z = i / 21;
    g.globalAlpha = 0.024 + 0.053 * sin(z * Math.PI) ** 2;
    g.lineWidth = i % 7 === 0 ? 0.85 : 0.45;
    g.strokeStyle = ink;
    g.beginPath();
    for (let j = 0; j <= 85; j++) {
      const x = left + ((right - left) * j) / 85;
      const u = (x - center) / width;
      const y =
        cy +
        sin(u * 6 + t * 1.72 + z * 1.83) * (22 + z * 19) +
        cos(u * 12 + z * 2.71 - t * 1.02) * 13 +
        u * 27;
      if (j === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }
  // First, second and third harmonics blended: the loop moves from a ring to a figure eight and on
  // to a three-lobed knot without ever changing paths.
  const speed = t * (1.59 + swirl * 0.32);
  const lean = sin(0.98 * t) * 0.156 + swirl * 0.09 + py * 0.13;
  const swing = sin(t * 0.91 + 0.67);
  for (let i = 0; i <= POINTS; i++) {
    const a = UNIT[i]!;
    const n = 2 * i;
    const tear = 0.21 * cos(2 * a.u + 1.61 * t) + 0.13 * sin(fold * a.u - 2.18 * t + phase);
    const x =
      a.x * (0.78 + tear) +
      0.19 * a.s2 * wave +
      0.135 * cos(3 * a.u + t * 1.91) +
      0.09 * sin(2 * a.u + t);
    const y =
      (0.63 - 0.39 * squish) * a.y +
      (0.26 + 0.34 * squish) * sin(2 * a.u + 2.32 * t) +
      0.175 * cos(fold * a.u - 1.31 * t + phase) +
      x * lean;
    const radius = (0.22 + 0.115 * sin(a.u * 2 + t * 1.64)) * (1.03 + 0.15 * wave);
    const twist =
      (fold === 4 ? 3 : 2) * a.u + speed + 0.62 * sin(fold * a.u - 1.17 * t) + px * 0.69 + phase;
    const edge = cos(twist) * radius;
    const deep = sin(twist) * radius;
    spine[n] = center + sx * (x + 0.13 * sin(a.u + 1.25 * t) * lobe);
    spine[n + 1] = cy + sy * y;
    across[n] = sx * (edge * a.x + 0.24 * deep * a.y + 0.11 * a.s3);
    across[n + 1] = sy * (a.y * edge + deep * (0.48 + 0.42 * swing) + 0.065 * a.c2);
    depth[n] = sx * (0.78 * a.x * deep - 0.17 * a.y * edge);
    depth[n + 1] = sy * (a.y * deep - 0.58 * edge - 0.06 * a.s2);
  }
  const at = (n: number, k: number, v: number) => spine[n]! + across[n]! * k + depth[n]! * v;
  const fibre = (z: number, lineWidth: number, alpha: number, style: CanvasGradient | string) => {
    const k = cos(z);
    const v = sin(z);
    g.beginPath();
    g.moveTo(at(0, k, v), at(1, k, v));
    for (let j = 2; j <= POINTS * 2; j += 2) g.lineTo(at(j, k, v), at(j + 1, k, v));
    g.closePath();
    g.globalAlpha = alpha;
    g.lineWidth = lineWidth;
    g.strokeStyle = style;
    g.stroke();
  };
  for (let k = 0; k < 12; k++) fibre((k / 12) * TAU, 7.5, 0.016, ink);
  const count = calm ? 47 : 79;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    const shine = 0.5 + 0.5 * sin(a * 2 + speed * 0.7);
    fibre(a, 0.72 + 0.56 * shine, 0.079 + 0.15 * shine ** 2, ink);
  }
  for (let i = 0; i < 6; i++) {
    const a = (i * TAU) / 6 - 0.42 * t;
    fibre(a, i === 0 ? 0.95 : 0.46, i === 0 ? 0.64 : 0.31, i % 2 === 0 ? c.light : ink);
    const position = ((t * (0.29 + i * 0.033) + 0.17 * i + seed) * POINTS) % POINTS;
    const j = 2 * Math.floor(position);
    const f = position - j / 2;
    const k = cos(a);
    const v = sin(a);
    const x = at(j, k, v) * (1 - f) + at(j + 2, k, v) * f;
    const y = at(j + 1, k, v) * (1 - f) + at(j + 3, k, v) * f;
    glow(x, y, 27, 17, i % 2 ? c.second : c.third, 0.28);
    glow(x, y, 4.4, 4.4, c.light, 0.57);
  }
  for (const spark of SPARKS) {
    const k = spark.speed * t + spark.phase;
    const x = center + (spark.x - 0.5) * width * 1.82 + 13 * sin(k * 1.23);
    const y = H * spark.y + 7 * cos(k * 1.56);
    const alpha = (0.5 + 0.5 * sin(k * 2)) ** 2 * spark.z;
    const s = (0.29 + spark.z * 0.65) * (1 + 0.62 * pulse);
    g.fillStyle = spark.life < 0.55 ? c.light : spark.life < 0.86 ? c.first : c.second;
    g.globalAlpha = Math.min(0.98, alpha * (0.78 + 0.34 * pulse));
    g.beginPath();
    g.arc(x, y, s, 0, TAU);
    g.fill();
    if (spark.life > 0.91 && alpha > 0.35) {
      g.fillRect(x - 2 * s, y - 0.25, 4 * s, 0.5);
      g.fillRect(x - 0.25, y - 2 * s, 0.5, 4 * s);
    }
  }
  g.globalCompositeOperation = "source-over";
  g.globalAlpha = 1;
}

/**
 * Sizes `node`'s drawing buffer to its box, up to 1.75 pixels a point (and no more than 1536
 * across). A still frame needs paint on the first visible draw and whenever resizing clears it.
 */
export function sizeCanvas(node: HTMLCanvasElement, painted = false): boolean {
  const width = node.clientWidth;
  const height = node.clientHeight;
  if (!width || !height) return false;
  const scale = Math.max(1, Math.min(1.75, globalThis.devicePixelRatio || 1, 1536 / width));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (w === node.width && h === node.height) return !painted;
  node.width = w;
  node.height = h;
  return true;
}
