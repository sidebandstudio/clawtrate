// How far a creature reaches from the centre of its 40-unit grid, in every pose
// its motions pass through: the circle the app and its saved picture crop to
// has radius 20. Conservative: a curve is bounded by its control points, a
// stroke by half its width all round, and a part clipped to an eye is left to
// the eye that clips it.
import {
  AVATAR_MOTIONS,
  type AvatarKeyframe,
  type AvatarScene,
  type AvatarShape,
} from "../src/avatar.ts";

type M = [number, number, number, number, number, number]; // a b c d e f, as SVG
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (p: M, q: M): M => [
  p[0] * q[0] + p[2] * q[1],
  p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3],
  p[1] * q[2] + p[3] * q[3],
  p[0] * q[4] + p[2] * q[5] + p[4],
  p[1] * q[4] + p[3] * q[5] + p[5],
];
const translate = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const scale = (k: number, l = k): M => [k, 0, 0, l, 0, 0];
const rotate = (deg: number): M => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
};
const about = (x: number, y: number, m: M) => mul(translate(x, y), mul(m, translate(-x, -y)));
const apply = (m: M, [x, y]: [number, number]): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];
/** How much a matrix can stretch a length: its largest singular value. */
const stretch = (m: M) => {
  const [a, b, c, d] = m;
  const s = a * a + b * b + c * c + d * d;
  const det = a * d - b * c;
  return Math.sqrt((s + Math.sqrt(Math.max(0, s * s - 4 * det * det))) / 2);
};

const transformCache = new Map<string, M>();
function parseTransform(text: string): M {
  const cached = transformCache.get(text);
  if (cached) return cached;
  let m = I;
  for (const [, name, args] of text.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const n = args!
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (name === "translate") m = mul(m, translate(n[0]!, n[1] ?? 0));
    else if (name === "scale") m = mul(m, scale(n[0]!, n[1] ?? n[0]!));
    else if (name === "rotate")
      m = mul(m, n.length === 3 ? about(n[1]!, n[2]!, rotate(n[0]!)) : rotate(n[0]!));
    else throw new Error(`transform ${name}`);
  }
  transformCache.set(text, m);
  return m;
}

/** Every end and control point of a path. */
const pathPointsCache = new Map<string, Array<[number, number]>>();
function pathPoints(d: string): Array<[number, number]> {
  const cached = pathPointsCache.get(d);
  if (cached) return cached;
  const tokens = d.match(/[MLQCSHVZ]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/gi)!;
  const out: Array<[number, number]> = [];
  let command = "";
  let x = 0;
  let y = 0;
  let control: [number, number] = [0, 0];
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i]!)) command = tokens[i++]!;
    if (command === "Z") continue;
    if (command === "H") x = num();
    else if (command === "V") y = num();
    else if (command === "M" || command === "L") [x, y] = [num(), num()];
    else if (command === "Q") {
      out.push([num(), num()]);
      [x, y] = [num(), num()];
    } else if (command === "C") {
      out.push([num(), num()]);
      control = [num(), num()];
      out.push(control);
      [x, y] = [num(), num()];
    } else if (command === "S") {
      out.push([2 * x - control[0], 2 * y - control[1]]);
      control = [num(), num()];
      out.push(control);
      [x, y] = [num(), num()];
    } else throw new Error(`path ${command}`);
    out.push([x, y]);
  }
  pathPointsCache.set(d, out);
  return out;
}

const UNIT_RING: ReadonlyArray<readonly [number, number]> = Array.from({ length: 48 }, (_, k) => {
  const t = (k / 48) * Math.PI * 2;
  return [Math.cos(t), Math.sin(t)] as const;
});

const STROKE_RING: ReadonlyArray<readonly [number, number]> = Array.from({ length: 8 }, (_, k) => {
  const t = (k / 8) * Math.PI * 2;
  const inv = 1 / Math.cos(Math.PI / 8);
  return [Math.cos(t) * inv, Math.sin(t) * inv] as const;
});

/** Points on a shape's outline in its own space, and the stroke's half width. */
function outline(shape: AvatarShape): { points: Array<[number, number]>; pad: number } {
  const pad = shape.stroke && shape.stroke !== "none" ? (shape.strokeWidth ?? 1) / 2 : 0;
  const ring = (cx: number, cy: number, rx: number, ry: number): Array<[number, number]> =>
    UNIT_RING.map(([c, s]) => [cx + rx * c, cy + ry * s]);
  switch (shape.kind) {
    case "circle":
      return { points: ring(shape.cx, shape.cy, shape.r, shape.r), pad };
    case "ellipse":
      return { points: ring(shape.cx, shape.cy, shape.rx, shape.ry), pad };
    case "rect":
      return {
        points: [
          [shape.x, shape.y],
          [shape.x + shape.width, shape.y],
          [shape.x, shape.y + shape.height],
          [shape.x + shape.width, shape.y + shape.height],
        ],
        pad,
      };
    case "path":
      return { points: pathPoints(shape.d), pad };
    default:
      return { points: [], pad };
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

type Values = { r: number; sx: number; sy: number; tx: number; ty: number; opacity: number };

/** Each value at `t` from the keyframes either side that give it, as CSS runs one a keyframe leaves out. */
function valuesAt(frames: AvatarKeyframe[], t: number): Values {
  const at = (get: (f: AvatarKeyframe) => number | undefined, rest: number) => {
    const given = frames.filter((f) => get(f) !== undefined);
    const before = given.findLast((f) => f.at <= t);
    const after = given.find((f) => f.at > t);
    if (!before) return after ? get(after)! : rest;
    if (!after) return get(before)!;
    return lerp(get(before)!, get(after)!, (t - before.at) / (after.at - before.at));
  };
  const sx = (f: AvatarKeyframe) => (typeof f.scale === "number" ? f.scale : f.scale?.[0]);
  const sy = (f: AvatarKeyframe) => (typeof f.scale === "number" ? f.scale : f.scale?.[1]);
  return {
    r: at((f) => f.rotate, 0),
    sx: at(sx, 1),
    sy: at(sy, 1),
    tx: at((f) => f.translate?.[0], 0),
    ty: at((f) => f.translate?.[1], 0),
    opacity: at((f) => f.opacity, 1),
  };
}

/** The poses a motion passes through, sampled between its keyframes, each with its opacity. */
const posesCache = new Map<string, Array<{ m: M; opacity: number }>>();
function poses(name: keyof typeof AVATAR_MOTIONS, origin: [number, number]) {
  const key = `${name}:${origin[0]},${origin[1]}`;
  const cached = posesCache.get(key);
  if (cached) return cached;
  const frames = AVATAR_MOTIONS[name].frames;
  const out: Array<{ m: M; opacity: number }> = [];
  const pose = (t: number) => {
    const v = valuesAt(frames, t);
    // CSS order: translate, rotate, scale, all about the origin.
    return {
      m: about(
        origin[0],
        origin[1],
        mul(translate(v.tx, v.ty), mul(rotate(v.r), scale(v.sx, v.sy))),
      ),
      opacity: v.opacity,
    };
  };
  // A long motion's keyframes are close together: its ends and middles are enough, and keep
  // nested motions (an arm tapping on a typing body) from multiplying past memory.
  const steps = frames.length > 5 ? 2 : 8;
  const seen = new Set<string>();
  for (let n = 0; n + 1 < frames.length; n++)
    for (let s = 0; s <= steps; s++) {
      const t = lerp(frames[n]!.at, frames[n + 1]!.at, s / steps);
      const here = pose(t);
      // A pose takes the opacity of the stretch just before it too: a ring fading to nothing as
      // it grows is still faintly there right up to its widest.
      const before =
        s > 0
          ? pose(lerp(frames[n]!.at, frames[n + 1]!.at, (s - 1) / steps)).opacity
          : here.opacity;
      const opacity = Math.max(here.opacity, before);
      // A motion that only changes a dash, such as a snapping claw, has one pose.
      const key = `${here.m.map((v) => v.toFixed(4))}:${opacity}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ m: here.m, opacity });
    }
  posesCache.set(key, out);
  return out;
}

/**
 * A shape's own opacity, unless its motion fades it in and out: then the
 * motion's, as on screen, so a keystroke mark or a laptop being put away
 * counts while it shows though its still pose is hidden.
 */
const ownOpacity = (shape: AvatarShape) =>
  shape.motion && AVATAR_MOTIONS[shape.motion].frames.some((frame) => frame.opacity !== undefined)
    ? 1
    : (shape.opacity ?? 1);

/** The poses a shape's own placement takes: its pose rotation, or its motion. */
function placements(shape: AvatarShape): Array<{ m: M; opacity: number }> {
  const origin = shape.origin ?? [0, 0];
  const base = shape.transform ? parseTransform(shape.transform) : I;
  const own = (m: M) => mul(m, base);
  const list: Array<{ m: M; opacity: number }> = [];
  if (shape.motion)
    for (const pose of poses(shape.motion, origin))
      list.push({ m: own(pose.m), opacity: pose.opacity });
  else
    list.push({
      m: own(shape.rotate ? about(origin[0], origin[1], rotate(shape.rotate)) : I),
      opacity: 1,
    });
  return list;
}

/**
 * The scene without what the creature has beside it on the grid (its laptop, a
 * question, sparks), which is drawn at its own size and may cross the circle.
 */
function creatureOf(scene: AvatarScene): AvatarShape {
  return { ...scene.root, children: scene.root.children.filter((c) => c.part === "creature") };
}

/**
 * Every visible point of the scene, fitted as the renderer fits it, with
 * strokes widened out in eight directions. Every pose with any opacity at all
 * counts, however faint.
 */
export function scenePoints(scene: AvatarScene, fitted = true): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const fit = fitted ? about(20, 20, scale(scene.fit)) : I;
  const shift = fitted && scene.shift ? translate(scene.shift[0], scene.shift[1]) : I;
  const walk = (shape: AvatarShape, parents: Array<{ m: M; opacity: number }>) => {
    if (shape.clip) return;
    const mine: Array<{ m: M; opacity: number }> = [];
    for (const parent of parents)
      for (const p of placements(shape))
        mine.push({ m: mul(parent.m, p.m), opacity: parent.opacity * p.opacity });
    if (shape.kind === "group") {
      for (const child of shape.children) walk(child, mine);
      return;
    }
    const { points, pad } = outline(shape);
    for (const { m, opacity } of mine) {
      if (opacity * ownOpacity(shape) <= 0) continue;
      // A stroke that keeps its width on screen: at 18 px one pixel is 40/18 grid units.
      const width = shape.fixedStroke ? ((shape.strokeWidth ?? 1) * 40) / 18 / 2 : pad * stretch(m);
      for (const point of points) {
        const [x, y] = apply(m, point);
        if (width === 0) out.push([x, y]);
        else
          for (const [cx, cy] of STROKE_RING) {
            out.push([x + width * cx, y + width * cy]);
          }
      }
    }
  };
  walk(creatureOf(scene), [{ m: mul(shift, fit), opacity: 1 }]);
  return out;
}

/** The farthest any visible point of the scene, fitted, reaches from the grid's centre (20, 20). */
export function sceneReach(scene: AvatarScene): number {
  let reach = 0;
  for (const [x, y] of scenePoints(scene)) reach = Math.max(reach, Math.hypot(x - 20, y - 20));
  return reach;
}

/** The convex hull of some points: all the smallest enclosing circle needs. */
export function hull(points: Array<[number, number]>): Array<[number, number]> {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Array<[number, number]>) => {
    const out: Array<[number, number]> = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0)
        out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The smallest circle round some points, near enough: its centre and radius. */
export function enclosing(all: Array<[number, number]>): { x: number; y: number; r: number } {
  const points = hull(all);
  let x = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  let y = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  let step = 1;
  for (let n = 0; n < 4000; n++) {
    let far = points[0]!;
    let best = 0;
    for (const p of points) {
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d > best) [best, far] = [d, p];
    }
    x += (far[0] - x) * step;
    y += (far[1] - y) * step;
    step *= 0.995;
  }
  let r = 0;
  for (const p of points) r = Math.max(r, Math.hypot(p[0] - x, p[1] - y));
  return { x, y, r };
}

/** A scene's outline before it is fitted: hulls of its visible points, by stroke half-width. */
export type Outline = Map<number, Array<[number, number]>>;
const hullsCache = new Map<string, Outline>();
const movedHullsCache = new Map<string, Outline>();

function place(
  own: Outline,
  poses: Array<{ m: M; opacity: number }>,
  visit: (width: number, m: M, points: Array<[number, number]>) => void,
) {
  for (const { m, opacity } of poses) {
    // As in `scenePoints`: a shape's own opacity hides every pose of it, a group's included.
    if (opacity <= 0) continue;
    const s = stretch(m);
    for (const [pad, points] of own)
      // Rounded up, so poses whose stretch differs only in its last digits share a hull.
      visit(pad < 0 ? pad : Math.ceil(pad * s * 1e6) / 1e6, m, points);
  }
}

function applyPlacements(
  own: Outline,
  shape: AvatarShape,
  poses = placements(shape).map(({ m, opacity }) => ({
    m,
    opacity: opacity * ownOpacity(shape),
  })),
): Outline {
  const out: Outline = new Map();
  place(own, poses, (width, m, points) => {
    const moved = out.get(width) ?? [];
    for (const point of points) moved.push(apply(m, point));
    out.set(width, moved);
  });
  for (const [pad, points] of out) if (points.length > 3) out.set(pad, hull(points));
  return out;
}

/**
 * A shape's visible outline in its parent's frame over every pose its own
 * placement takes, as convex hulls by stroke half-width (a negative width is a
 * stroke kept a fixed width on screen, in grid units at 18 px). Collapsing each
 * group to hulls before its parents move it keeps nested motions, such as a
 * hat tipping on a hop, from multiplying their poses.
 */
function hulls(shape: AvatarShape, mode: "outline" | "box" | "part" = "part"): Outline {
  if (shape.clip) return new Map();
  // At the scene root, distribute the root's own placements across its direct children
  // and memoize each `(child, rootPlacement)` hull: affine transforms distribute over convex-hull
  // unions, so sweeping tens of thousands of outfit combinations reuses every part's moved hull.
  if (mode !== "part" && shape.kind === "group") {
    // The root and the body and fit groups that each hold one group (`avatarScene`) place the
    // parts together: their placements, multiplied, are the parts' root placement.
    const chain = [shape];
    let inner = shape;
    while (
      inner.children.length === 1 &&
      inner.children[0]!.kind === "group" &&
      !inner.children[0]!.clip
    ) {
      inner = inner.children[0]!;
      chain.push(inner);
    }
    let poses = [{ m: I, opacity: 1 }];
    for (const link of chain)
      poses = poses.flatMap((outer) =>
        placements(link).map(({ m, opacity }) => ({
          m: mul(outer.m, m),
          opacity: outer.opacity * opacity * ownOpacity(link),
        })),
      );
    const out: Outline = new Map();
    if (mode === "box") {
      // No more rotations after this placement. The extreme coordinates of
      // the parts give the same box as their combined hull, one per stroke.
      for (const child of inner.children)
        place(hulls(child), poses, (width, m, points) => {
          if (!points.length) return;
          const corners: Array<[number, number]> = out.get(width) ?? [
            [Infinity, Infinity],
            [-Infinity, -Infinity],
          ];
          const low = corners[0]!;
          const high = corners[1]!;
          for (const p of points) {
            const [x, y] = apply(m, p);
            low[0] = Math.min(low[0], x);
            low[1] = Math.min(low[1], y);
            high[0] = Math.max(high[0], x);
            high[1] = Math.max(high[1], y);
          }
          out.set(width, corners);
        });
      return out;
    }
    const placementKey = JSON.stringify(
      chain.map((link) => [
        link.motion ?? "",
        link.origin ?? null,
        link.transform ?? "",
        link.rotate ?? 0,
        link.opacity ?? 1,
      ]),
    );
    for (const child of inner.children) {
      if (child.clip) continue;
      const childKey = JSON.stringify(child);
      const movedKey = `${placementKey}|${childKey}`;
      let moved = movedHullsCache.get(movedKey);
      if (!moved) {
        const base = hullsCache.get(childKey) ?? hulls(child);
        moved = applyPlacements(base, shape, poses);
        if (movedHullsCache.size >= 50_000) movedHullsCache.clear();
        movedHullsCache.set(movedKey, moved);
      }
      for (const [pad, points] of moved) {
        const list = out.get(pad);
        if (list) list.push(...points);
        else out.set(pad, [...points]);
      }
    }
    for (const [pad, points] of out) if (points.length > 3) out.set(pad, hull(points));
    return out;
  }
  const cacheKey = JSON.stringify(shape);
  const cached = hullsCache.get(cacheKey);
  if (cached) return cached;
  const own = new Map<number, Array<[number, number]>>();
  const add = (map: typeof own, pad: number, points: Array<[number, number]>) => {
    const list = map.get(pad);
    if (list) list.push(...points);
    else map.set(pad, [...points]);
  };
  if (shape.kind === "group") {
    for (const child of shape.children)
      for (const [pad, points] of hulls(child)) add(own, pad, points);
    for (const [pad, points] of own) if (points.length > 3) own.set(pad, hull(points));
  } else if (ownOpacity(shape) > 0) {
    const { points, pad } = outline(shape);
    add(own, shape.fixedStroke ? -((shape.strokeWidth ?? 1) * 40) / 18 / 2 : pad, points);
  }
  const out = applyPlacements(own, shape);
  if (hullsCache.size >= 50_000) hullsCache.clear();
  hullsCache.set(cacheKey, out);
  return out;
}

/** The scene's outline, with each stroke as the round-capped band it is (`hulls`). */
export function sceneOutline(scene: AvatarScene): Outline {
  return hulls(creatureOf(scene), "outline");
}

export function sceneBox(scene: AvatarScene) {
  return fittedBox(hulls(creatureOf(scene), "box"), scene.fit, scene.shift);
}

/** How far an outline, drawn with this fit and shift, reaches from the grid's centre. */
export function fittedReach(outline: Outline, fit: number, shift: [number, number]): number {
  let reach = 0;
  for (const [pad, points] of outline) {
    const width = pad < 0 ? -pad : pad * fit;
    for (const [x, y] of points)
      reach = Math.max(
        reach,
        Math.hypot(shift[0] + fit * (x - 20), shift[1] + fit * (y - 20)) + width,
      );
  }
  return reach;
}

/** The box an outline, drawn with this fit and shift, covers on the grid. */
export function fittedBox(
  outline: Outline,
  fit: number,
  shift: [number, number],
): { left: number; right: number; top: number; bottom: number } {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const [pad, points] of outline) {
    const width = pad < 0 ? -pad : pad * fit;
    for (const [x, y] of points) {
      const [u, v] = [20 + shift[0] + fit * (x - 20), 20 + shift[1] + fit * (y - 20)];
      box.left = Math.min(box.left, u - width);
      box.right = Math.max(box.right, u + width);
      box.top = Math.min(box.top, v - width);
      box.bottom = Math.max(box.bottom, v + width);
    }
  }
  return box;
}

/**
 * How far any visible point of the scene, fitted, reaches from the grid's
 * centre: the same outline as `sceneReach`, a little tighter on strokes, and
 * fast enough for every creature in every outfit.
 */
export function outfitReach(scene: AvatarScene): number {
  return fittedReach(sceneOutline(scene), scene.fit, scene.shift);
}
