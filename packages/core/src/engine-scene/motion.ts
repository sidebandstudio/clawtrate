// Clawling and the car share a 730 × 348 drawing. Each pose moves only named pieces of it.
// The clock controls the movement within a phase. Only the engine can change the phase.
import type { Repair } from "../engine-repair.ts";

type Matrix = [number, number, number, number, number, number];
export type Part = { matrix?: Matrix; opacity?: number };
type Frame = Map<string, Part>;

const RESTART = 8.2;
const SUCCESS = 11.2;
const rad = Math.PI / 180;
const { sin, cos, PI } = Math;
const clamp = (x: number) => Math.max(0, Math.min(x, 1));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const part = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
const ease = (t: number, a: number, b: number) => {
  const f = part(t, a, b);
  return f * f * (3 - 2 * f);
};
const hold = (t: number, a: number, b: number, c: number, d: number) =>
  ease(t, a, b) * (1 - ease(t, c, d));

type Keys = readonly (readonly [number, number])[];
function mix(t: number, keys: Keys) {
  let [start, from] = keys[0]!;
  for (let i = 1; i < keys.length; i++) {
    const [end, to] = keys[i]!;
    if (t <= end) return lerp(from, to, ease(t, start, end));
    start = end;
    from = to;
  }
  return from;
}

// Put a part's local pivot at (x, y) with rotation and scale about that pivot. The six
// coefficients are the native SVG matrix, so neither renderer has to parse a transform list.
function pose(x: number, y: number, angle = 0, sx = 1, sy = sx, px = 0, py = 0): Matrix {
  const c = cos(angle * rad),
    s = sin(angle * rad);
  return [
    c * sx,
    s * sx,
    -s * sy,
    c * sy,
    x - px * sx * c + py * sy * s,
    y - px * sx * s - py * sy * c,
  ];
}

function move(frame: Frame, id: string, matrix: Matrix) {
  const piece = frame.get(id);
  if (piece) piece.matrix = matrix;
  else frame.set(id, { matrix });
}
function show(frame: Frame, id: string, opacity: number) {
  const piece = frame.get(id);
  if (piece) piece.opacity = opacity;
  else frame.set(id, { opacity });
}

// Both ends of a 100-unit rod stay pinned, even while the two joints move independently.
function link(frame: Frame, id: string, ax: number, ay: number, bx: number, by: number) {
  const x = bx - ax,
    y = by - ay;
  const length = Math.hypot(x, y) || 1;
  move(frame, id, [x / 100, y / 100, -y / length, x / length, ax, ay]);
}

const strokes: Keys = [
  // Wind up, clamp, then the short unloaded return of a ratchet.
  [0, 26],
  [0.37, 9],
  [0.55, 12],
  [0.84, 49],
  [0.98, 45],
  [1.37, 10],
  [1.51, 13],
  [1.77, 46],
  [1.88, 43],
  [2.27, 6],
  [2.51, 7.5],
  [2.84, 53],
  [2.99, 48],
  [3.32, 36],
  [3.63, 53],
  [4.04, 22],
  [4.25, 22],
  [4.55, 6],
  [4.87, 41],
  [4.98, 38],
  [5.43, 8],
  [5.75, 46],
  [5.87, 42],
  [6.29, 12],
  [6.57, 14],
  [6.78, 19],
  [6.94, 15],
  [7.12, 13],
  [7.38, 50],
  [7.54, 43],
  [7.82, 51],
  [8.15, 27],
  [8.2, 26],
];
const pulls = [0.84, 1.77, 2.84, 4.87, 5.75, 7.38] as const;
const starts = [8.98, 9.88, 11.12] as const;
const blinks = [1.18, 3.24, 5.02, 7.72, 9.54, 10.62, 13.97] as const;
function pulse(t: number, list: readonly number[], before: number, after: number) {
  let p = 0;
  for (const time of list)
    p = Math.max(p, hold(t, time - before, time, time + 0.018, time + after));
  return p;
}
function arc(t: number, start: number, duration: number) {
  const p = part(t, start, start + duration);
  return 4 * p * (1 - p);
}
function showExpression(frame: Frame, key: string) {
  for (const id of ["focus", "smile", "oh", "yay", "oops"]) show(frame, id, id === key ? 1 : 0);
}
// The hood is a single rigid sheet. Its two axes are projected onto the windscreen hinge
// and the hinge-to-latch direction. Its reverse face takes over as it passes edge-on.
function bonnet(frame: Frame, degrees: number) {
  const h = degrees * rad,
    vx = -0.602 * cos(h),
    vy = 0.332 * cos(h) - 1.038 * sin(h);
  const m: Matrix = [1, 0.11, vx, vy, 319, 145];
  const behind = vy - 0.11 * vx < 0;
  move(frame, "underhood", m);
  move(frame, "hoodOutside", m);
  show(frame, "underhood", behind ? 1 : 0);
  show(frame, "hoodOutside", behind ? 0 : 1);
  const lift = ease(degrees, 25, 65);
  const px = 319 + 154 + vx * 104;
  const py = 145 + 0.11 * 154 + vy * 104;
  link(frame, "hoodStay", 451, 181, lerp(343, px, lift), lerp(180, py, lift));
  show(frame, "hoodStay", ease(lift, 0.1, 0.6));
}
function puff(frame: Frame, t: number) {
  let p = 0,
    alpha = 0;
  for (const time of starts) {
    if (t < time || t > time + 0.84) continue;
    p = part(t, time, time + 0.84);
    alpha = hold(p, 0, 0.1, 0.38, 1);
  }
  show(frame, "puffA", alpha * 0.86);
  show(frame, "puffB", alpha);
  if (alpha > 0) {
    move(frame, "puffA", pose(668 + 23 * p, 239 - 43 * p * p, p * 62, 0.26 + 0.74 * p));
    move(frame, "puffB", pose(661 + 26 * p, 243 - 24 * p * p, 0, 0.4 + 0.41 * p));
  }
}
function machine(frame: Frame, t: number, failed: boolean) {
  const start = failed ? 0 : pulse(t, starts, 0.09, 0.34);
  const firing = failed
    ? 0
    : hold(t, SUCCESS - 0.11, SUCCESS + 0.11, SUCCESS + 0.75, SUCCESS + 1.48);
  const churn = sin(t * 56) * start,
    shake = firing * sin(t * 48);
  const rev = failed
    ? 0
    : mix(t, [
        [11.07, 0],
        [11.22, 3],
        [11.4, -4.3],
        [11.62, 1],
        [11.75, 0],
        [11.95, 3.6],
        [12.08, -2.5],
        [12.26, 0.65],
        [12.43, 0],
      ]);
  const idle = failed ? 0 : ease(t, 12.16, 12.8) * sin(t * 9) * 0.38;
  move(
    frame,
    "bodywork",
    pose(
      488 + 0.8 * churn + 0.24 * shake,
      262 + rev + 1.44 * churn + shake + idle,
      -0.44 * churn - rev * 0.1,
      1,
      1,
      488,
      262,
    ),
  );
  const close = failed
    ? 0
    : mix(t, [
        [11.35, 0],
        [11.53, -0.065],
        [11.65, 0.07],
        [11.79, 0.43],
        [11.96, 1],
        [12.035, 0.918],
        [12.15, 1],
      ]);
  bonnet(frame, 65 * (1 - close) + churn * 0.8);
  const sink = failed ? 0 : ease(t, 11.34, 11.82);
  move(frame, "motor", pose(1.9 * churn + shake, sink * 99 + 2.6 * churn + 1.2 * shake));
  show(frame, "motor", 1 - ease(sink, 0.89, 1));
  const spin = failed
    ? 0
    : 232 * ease(t, 8.79, 9.6) + 344 * ease(t, 9.68, 10.64) + 924 * ease(t, 10.91, 11.95);
  move(frame, "fan", pose(0, 0, spin));
  const on = failed
    ? 0
    : mix(t, [
        [11.18, 0],
        [11.27, 0.86],
        [11.42, 0.3],
        [11.53, 0.94],
        [11.75, 0.82],
        [12.04, 1],
        [12.7, 0.86],
      ]);
  show(frame, "lights", on);
  show(frame, "lightWinks", failed ? 0 : hold(t, 12, 12.11, 12.33, 12.62));
  const tw = failed ? 0 : arc(t, 12.46, 0.7);
  show(frame, "shine", tw);
  if (tw > 0) move(frame, "shine", pose(409, 211, (t - 12.46) * 72, tw));
  puff(frame, failed ? 0 : t);
}
function bolts(frame: Frame, t: number) {
  let angleA = 0,
    angleB = 0;
  for (const [i, time] of pulls.entries()) {
    const start = [0.55, 1.51, 2.51, 4.55, 5.43, 7.12][i]!;
    const delta = mix(Math.min(time, Math.max(start, t)), strokes) - mix(start, strokes);
    if (i < 3) angleA += delta;
    else angleB += delta;
  }
  move(frame, "boltA", pose(0, 0, angleA));
  move(frame, "boltB", pose(0, 0, angleB));
  const snap = pulse(t, pulls, 0.06, 0.32);
  show(frame, "click", snap);
  if (snap > 0)
    move(frame, "click", pose(t < 3.5 ? 289 : 310, t < 3.5 ? 145 : 169, -4, 0.82 + 0.17 * snap));
  const glint = pulse(t, [0.17, 3.69, 8.54, 12.72], 0.13, 0.29);
  show(frame, "wrenchGlint", glint);
  if (glint > 0) move(frame, "wrenchGlint", pose(-93, -13, t * 134, glint * 0.7));
}

// Grip coordinates are computed from the cast handle length. The pose leans from the
// bottom of the shell. The pupils track the fastener, then look up at the headlights.
function actor(frame: Frame, t: number, failed: boolean, failTime: number) {
  const down = failed ? ease(failTime, 0, 0.54) : 0;
  const slump = failed ? arc(failTime, 0.07, 0.53) : 0;
  const arrive = failed ? 0 : ease(t, RESTART, RESTART + 0.69);
  const finish = failed ? 0 : ease(t, SUCCESS, SUCCESS + 0.46);
  const focused = (1 - arrive) * (1 - down);
  const bolt = hold(t, 3.36, 4.04, 7.61, 8.16);
  const effort = hold(t, 6.12, 6.49, 7.09, 7.32);
  const tremor = (sin(t * 56) * 0.96 + sin(t * 36) * 0.45) * effort;
  const a = mix(t, strokes) + tremor;
  const up = clamp((a - 8) / 41);
  const anticipate = pulse(t, pulls, 0.24, 0.27);
  const lift = arc(t, 3.36, 0.68) + arc(t, 7.61, 0.55);
  const grab = arc(t, 8.2, 0.73) * (1 - down);
  const bounce = failed ? 0 : pulse(t, starts, 0.067, 0.41);
  const flinch = failed ? 0 : pulse(t, starts, 0.05, 0.22);
  const jump = failed ? 0 : arc(t, 11.51, 0.69) * 34 + arc(t, 12.22, 0.37) * 11;
  const extra = arc(t, 7.22, 0.4) * 8 * focused;
  const weight = (failed ? 0 : pulse(t, [11.44, 12.202, 12.6], 0.115, 0.12)) * 0.088;
  const breathe = sin((2 * PI * t * 3) / RESTART);
  const scale = 5.25;
  const ux = scale * (1 + weight * 0.66 - 0.024 * up * focused);
  const uy =
    scale *
    (1 -
      weight +
      0.008 * breathe +
      (0.023 * up - 0.031 * (1 - up)) * focused -
      0.046 * down -
      0.036 * slump);
  const x =
    125 +
    focused * (bolt * 10 + up * 4 - lift * 2 - 0.6 * tremor) -
    2 * arrive -
    3 * finish -
    0.4 * flinch +
    2 * down;
  const y = 223 - jump - extra - 2 * flinch;
  const tilt =
    (2.2 + 3.6 * up + bolt * 3.2 + tremor * 0.97) * focused +
    (1 - down) *
      (arrive * (-1.9 - bounce * 4.6) - finish * 2.1 + sin((t * 2 * PI * 5) / RESTART) * 0.55) +
    6 * down;
  move(frame, "clawling", pose(x, y, tilt, ux, uy, 20, 34));
  move(frame, "sitter", pose(x, 222, 0, 1 - jump / 127, 1 - jump / 103, 129, 222));
  show(frame, "sitter", 1 - jump / 49);
  const leftArm =
    6 +
    (-14 + up * 17 - 8 * lift) * focused +
    arrive * 4 +
    finish * 6 -
    bounce * 7 -
    down * 25 +
    sin((t * 2 * PI * 7) / RESTART) * 2;
  move(frame, "balance", pose(10.1, 27.5, leftArm, 1, 1, 10.1, 27.5));
  const catchBall = failed ? 0 : ease(t, 11.6, 11.87);
  show(frame, "pearl", catchBall);
  if (catchBall > 0)
    move(
      frame,
      "pearl",
      pose(2.03, -2.26, 0, catchBall + 0.16 * arc(t, 11.84, 0.24), undefined, 2.03, -2.26),
    );
  const bob = failed ? 0 : arc(t, 11.68, 0.68);
  move(
    frame,
    "cap",
    pose(
      20,
      18 - 1.96 * bob - 0.21 * anticipate - 0.28 * bounce,
      -6 + sin((t * 2 * PI * 6) / RESTART) * 2.4 - 13 * bob - 6 * down,
      1,
      1,
      20,
      18,
    ),
  );
  // The socket is stationary while the paw describes an arc. Only move it to unseat it.

  let wx = 289 + 21 * bolt + 4 * lift;
  let wy = 145 + 24 * bolt - 15 * lift;
  let theta = a;
  if (arrive > 0) {
    wx = lerp(wx, 215, arrive) + 4 * grab - 6 * flinch + 9 * finish;
    wy = lerp(wy, 202, arrive) - 27 * grab - 6 * flinch - 38 * finish - jump * 0.62 + 1.4 * breathe;
    theta =
      lerp(a, 81, arrive) +
      2 * grab +
      7 * flinch -
      5 * finish +
      sin(t * 4.5) * arrive * (1 + 3 * finish);
  }
  wx = lerp(wx, 214, down) - slump * 2;
  wy = lerp(wy, 213, down) + slump * 5;
  theta = lerp(theta, 84, down) + slump * 3;
  const sx = x + cos(tilt * rad) * ux * 9.9 + sin(tilt * rad) * uy * 6.5;
  const sy = y + sin(tilt * rad) * ux * 9.9 - cos(tilt * rad) * uy * 6.5;
  const gripX = wx - 62 * cos(theta * rad),
    gripY = wy - 62 * sin(theta * rad);
  move(frame, "wrench", pose(wx, wy, theta));
  link(frame, "reach", sx, sy, gripX, gripY);
  const raised = !failed && t >= 11.48 && t < 13.37;
  const excited = !failed && t >= 11.19;
  const strain = t > 6.45 && t < 7.2 && !failed;
  const gaze = hold(t, 2.93, 3.13, 3.43, 3.65) + hold(t, 7.54, 7.78, 7.91, 8.18) + finish;
  const squint = 1 - effort * 0.28 * (1 - down);
  const size = 1 + flinch * 0.086 + effort * 0.022;
  const watch = down > 0 ? down : arrive;
  for (const [j, id] of ["A", "B"].entries()) {
    const off = j * 0.028;
    const blink = failed ? arc(failTime, 0.09 + off, 0.18) : pulse(t - off, blinks, 0.074, 0.086);
    const stalkAngle =
      (1.1 + 1.8 * up + 1.3 * lift) * focused +
      sin((t * 2 * PI * 7) / RESTART + off) * 0.73 -
      2.5 * bounce +
      2 * finish +
      (j === 0 ? -7 : 7) * down;
    move(
      frame,
      "stalk" + id,
      pose(
        j ? 23.4 : 16.6,
        21.5,
        stalkAngle,
        1,
        1 - 0.12 * down - 0.04 * anticipate + 0.07 * bounce + 0.025 * finish,
      ),
    );
    move(frame, "eye" + id, pose(0, 0, -tilt - stalkAngle, size));
    move(frame, "lid" + id, pose(0, 0, 0, 1, Math.max(0.018, (1 - blink) * squint)));
    const px = lerp(lerp(0.98 - j * 0.07, 0.02, gaze) + 0.16 * watch, 0.37, down);
    const py = lerp(lerp(0.54 + 0.11 * bolt, 0.09, gaze) + 0.17 * watch, 1.14, down);
    move(frame, "pupil" + id, pose(px, py));
    show(frame, "pupil" + id, raised ? 0 : 1);
    show(frame, "happy" + id, raised ? 1 : 0);
  }
  move(frame, "face", pose(1.3 - 1.18 * finish, 0.1 - 0.24 * bounce + 0.33 * down));
  showExpression(
    frame,
    failed
      ? "oops"
      : excited
        ? "yay"
        : bounce > 0.1 || grab > 0.1
          ? "oh"
          : strain || (anticipate > 0.38 && focused > 0.2) || (t > 8.7 && t < 11.08)
            ? "focus"
            : "smile",
  );
  const sweat = arc(t, 6.35, 0.8) * (1 - down);
  show(frame, "sweat", Math.min(1, 2 * sweat));
  if (sweat > 0)
    move(
      frame,
      "sweat",
      pose(
        95 - 39 * part(t, 6.35, 7.15),
        98 - 14 * sweat + 58 * part(t, 6.35, 7.15),
        42,
        0.6 + 0.4 * sweat,
      ),
    );
  const uh = failed ? 0 : hold(t, 8.9, 9.04, 9.22, 9.5);
  show(frame, "surprise", uh);
  if (uh > 0) move(frame, "surprise", pose(119, 50 - 5 * uh, 0, uh));
  const heart = failed ? 0 : hold(t, 11.88, 12.19, 13.36, 13.95);
  show(frame, "kiss", heart);
  if (heart > 0)
    move(
      frame,
      "kiss",
      pose(
        151 + 8 * part(t, 11.9, 13.95),
        51 - 20 * ease(t, 11.88, 12.6) - 7 * ease(t, 13.21, 13.93),
        9 - 14 * sin(t * 5.5),
        heart * (0.92 + 0.12 * sin(t * 10.5)),
      ),
    );
  const stars = failed ? 0 : hold(t, 11.58, 11.82, 12.17, 12.76);
  show(frame, "finishStars", stars);
  if (stars > 0)
    move(frame, "finishStars", pose(150, 120, 0, 0.8 + 0.23 * stars, undefined, 150, 120));
  const sigh = failed ? hold(failTime, 0.25, 0.51, 0.7, 1.07) : 0;
  show(frame, "sigh", sigh * 0.52);
  if (sigh > 0) move(frame, "sigh", pose(170 + 16 * failTime, 186 + 9 * failTime, 0, sigh * 0.73));
}

// The first turn of the starter includes putting the wrench down. Subsequent attempts
// repeat just the two coughs. Neither loop can enter the headlight or celebration frames.
function timeFor(phase: Repair, elapsed: number | null) {
  switch (phase) {
    case "updating":
      return elapsed === null ? 0 : elapsed % RESTART;
    case "restarting":
      if (elapsed === null) return 9.29;
      return elapsed < 2.68 ? RESTART + elapsed : 8.88 + ((elapsed - 2.68) % 2);
    case "updated":
      return elapsed === null ? 12.88 : 11.07 + Math.min(3.1, elapsed);
    case "failed":
      return 4.49;
  }
}

/** Seconds since the reported phase began, or null for the still illustration. */
export function repairFrame(phase: Repair, elapsed: number | null) {
  const t = timeFor(phase, elapsed);
  const failed = phase === "failed";
  const frame: Frame = new Map();
  machine(frame, t, failed);
  actor(frame, t, failed, Math.min(1.12, elapsed ?? 1.12));
  bolts(frame, t);
  if (failed) {
    show(frame, "wrenchGlint", 0);
    show(frame, "click", 0);
  }
  return frame;
}

type Clock = {
  requestAnimationFrame: (tick: (now: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
};

/** Paint in place, without reconciling the artwork on each frame. Only the working scenes
 * loop. A result settles once, and a still illustration never asks for a frame. */
export function playRepair(
  phase: Repair,
  animate: boolean,
  paint: (id: string, part: Part) => void,
  clock: Clock,
) {
  let last: Frame = new Map();
  let pending: number | undefined;
  let start: number | undefined;
  let previous = -Infinity;
  const duration = phase === "updated" ? 3.1 : phase === "failed" ? 1.12 : Infinity;
  const draw = (elapsed: number | null) => {
    const next = repairFrame(phase, elapsed);
    for (const [id, piece] of next) {
      const old = last.get(id);
      if (
        old &&
        old.opacity === piece.opacity &&
        (!piece.matrix || piece.matrix.every((n, i) => old.matrix?.[i] === n))
      )
        continue;
      paint(id, piece);
    }
    last = next;
  };
  const tick = (now: number) => {
    start ??= now;
    const elapsed = (now - start) / 1000;
    // Bound the native drawing work on high refresh rate displays.
    if (now - previous >= 1000 / 30 - 1 || elapsed >= duration) {
      draw(elapsed);
      previous = now;
    }
    pending = elapsed < duration ? clock.requestAnimationFrame(tick) : undefined;
  };
  draw(animate ? 0 : null);
  if (animate) pending = clock.requestAnimationFrame(tick);
  return () => {
    if (pending !== undefined) clock.cancelAnimationFrame(pending);
  };
}
