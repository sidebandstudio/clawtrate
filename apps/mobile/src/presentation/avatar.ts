// The shared creature scene as react-native-svg props, and its keyframes
// sampled over time: what the desktop leaves to SVG attributes and CSS. Pure:
// no React, so the unit tests read it directly.

import {
  AVATAR_FINE_MIN_PX,
  AVATAR_MOTIONS,
  type AvatarKeyframe,
  type AvatarMotionName,
  type AvatarScene,
  type AvatarShape,
} from "@clawtrate/core";

type FrameValues = Omit<AvatarKeyframe, "at">;
export type AvatarFrame = { [Key in keyof FrameValues]: FrameValues[Key] | undefined };
type Value = keyof FrameValues;
const VALUES: Value[] = ["translate", "rotate", "scale", "opacity", "dash", "dashOffset"];

/** How far through its loop a motion is, and whether one that plays once has ended. */
function progressOf(name: AvatarMotionName, elapsed: number, delay: number) {
  const { duration, once } = AVATAR_MOTIONS[name];
  // A motion that plays once stays on its last keyframe, held from there on.
  if (once) {
    const progress = Math.min(Math.max((elapsed - delay) / duration, 0), 1);
    return { progress, ended: progress === 1 };
  }
  return { progress: ((elapsed - delay) % duration) / duration, ended: false };
}

/** The keyframes either side of `progress` that give this value, as CSS runs a value a keyframe leaves out. */
function around(frames: AvatarKeyframe[], value: Value, progress: number) {
  const given = frames.filter((frame) => frame[value] !== undefined);
  return {
    before: given.findLast((frame) => frame.at <= progress),
    after: given.find((frame) => frame.at > progress),
  };
}

const pairOf = (v: number | [number, number]): [number, number] =>
  typeof v === "number" ? [v, v] : v;

function mixed(a: FrameValues[Value], b: FrameValues[Value], amount: number): FrameValues[Value] {
  const mix = (x: number, y: number) => x + (y - x) * amount;
  if (typeof a === "number" && typeof b === "number") return mix(a, b);
  const [p, q] = [pairOf(a as number | [number, number]), pairOf(b as number | [number, number])];
  return [mix(p[0], q[0]), mix(p[1], q[1])];
}

/** Each value of a motion at `progress`, eased between the keyframes either side that give it. */
export function avatarValues(
  name: AvatarMotionName,
  progress: number,
  ease: (progress: number) => number,
): AvatarFrame {
  const { frames } = AVATAR_MOTIONS[name];
  const frame: AvatarFrame = {};
  for (const value of VALUES) {
    const { before, after } = around(frames, value, progress);
    if (!before) continue;
    const from = before[value];
    (frame as Record<Value, unknown>)[value] = after
      ? mixed(from, after[value], ease((progress - before.at) / (after.at - before.at)))
      : from;
  }
  return frame;
}

/**
 * Sample the same eased intervals and signed delays as the desktop's CSS
 * keyframes. A motion that plays once holds its first frame through its delay.
 */
export function avatarFrame(
  name: AvatarMotionName,
  elapsed: number,
  delay: number,
  ease: (progress: number) => number,
): AvatarFrame | undefined {
  if (elapsed < delay && !AVATAR_MOTIONS[name].once) return;
  return avatarValues(name, progressOf(name, elapsed, delay).progress, ease);
}

/**
 * How many milliseconds the frame stays as it is: until the delay ends, or
 * until the end of a held pose; for ever once a motion that plays once has
 * ended. 0 while the motion moves.
 */
export function avatarHold(name: AvatarMotionName, elapsed: number, delay: number): number {
  if (elapsed < delay) return delay - elapsed;
  const { progress, ended } = progressOf(name, elapsed, delay);
  if (ended) return Infinity;
  const { frames, duration } = AVATAR_MOTIONS[name];
  const holds = VALUES.every((value) => {
    const { before, after } = around(frames, value, progress);
    return !before || !after || JSON.stringify(before[value]) === JSON.stringify(after[value]);
  });
  const next = frames.find((frame) => frame.at > progress)?.at ?? 1;
  return holds ? (next - progress) * duration : 0;
}

export function fitTransform({ fit, shift: [x, y] }: Pick<AvatarScene, "fit" | "shift">): string {
  return `translate(${x} ${y}) translate(20 20) scale(${fit}) translate(-20 -20)`;
}

/** CSS saturate(0.4) brightness(0.85) in sRGB. Both are linear RGB operations,
 * so applying them to the scene's solid fills and strokes preserves blending. */
function mutedPaint(paint: string | undefined): string | undefined {
  if (!paint?.startsWith("#")) return paint;
  const hex = Number.parseInt(paint.slice(1), 16);
  const channels = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
  const luminance = 0.213 * channels[0]! + 0.715 * channels[1]! + 0.072 * channels[2]!;
  return (
    "#" +
    channels
      .map((channel) =>
        Math.round(0.85 * (0.4 * channel + 0.6 * luminance))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

export type AvatarSvgOptions = { size: number; clipId: string; muted: boolean; moving: boolean };

/** Adapt the shared shapes to react-native-svg props. Its dash lengths are in user units. */
export function avatarElement(
  shape: AvatarShape,
  { size, clipId, muted, moving }: AvatarSvgOptions,
  frame?: AvatarFrame,
) {
  if (shape.fine && size < AVATAR_FINE_MIN_PX) return null;

  const [ox, oy] = shape.origin ?? [0, 0];
  const rotate = moving ? (frame?.rotate ?? shape.rotate) : shape.rotate;
  const transforms: string[] = [];
  if (frame?.translate) transforms.push(`translate(${frame.translate.join(" ")})`);
  if (rotate || frame?.scale !== undefined) {
    transforms.push(`translate(${ox} ${oy})`);
    if (rotate) transforms.push(`rotate(${rotate})`);
    if (frame?.scale !== undefined) transforms.push(`scale(${pairOf(frame.scale).join(" ")})`);
    transforms.push(`translate(${-ox} ${-oy})`);
  }
  if (shape.transform) transforms.push(shape.transform);

  const dash = frame?.dash ?? shape.dash;
  // The spec's pincer is a circle with SVG pathLength=100. Native SVG has no
  // pathLength prop, so convert the percentages to its actual circumference.
  const unit = shape.kind === "circle" ? (2 * Math.PI * shape.r) / 100 : 1;
  const fill = shape.gradient
    ? `url(#${clipId}-${shape.gradient.id})`
    : muted
      ? mutedPaint(shape.fill)
      : shape.fill;
  const stroke = muted ? mutedPaint(shape.stroke) : shape.stroke;
  const opacity = frame?.opacity ?? shape.opacity;
  const props = {
    ...(fill !== undefined ? { fill } : {}),
    ...(stroke !== undefined ? { stroke } : {}),
    ...(shape.strokeWidth !== undefined ? { strokeWidth: shape.strokeWidth } : {}),
    ...(shape.round ? { strokeLinecap: "round" as const, strokeLinejoin: "round" as const } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(dash ? { strokeDasharray: dash.map((length) => length * unit) } : {}),
    ...(frame?.dashOffset !== undefined ? { strokeDashoffset: frame.dashOffset * unit } : {}),
    ...(shape.fixedStroke ? { vectorEffect: "non-scaling-stroke" as const } : {}),
    ...(transforms.length ? { transform: transforms.join(" ") } : {}),
    ...(shape.clip ? { clipPath: `url(#${clipId}-${shape.clip})` } : {}),
  };
  switch (shape.kind) {
    case "group":
      return { kind: shape.kind, props };
    case "path":
      return { kind: shape.kind, props: { ...props, d: shape.d } };
    case "circle":
      return { kind: shape.kind, props: { ...props, cx: shape.cx, cy: shape.cy, r: shape.r } };
    case "ellipse":
      return {
        kind: shape.kind,
        props: { ...props, cx: shape.cx, cy: shape.cy, rx: shape.rx, ry: shape.ry },
      };
    case "rect":
      return {
        kind: shape.kind,
        props: {
          ...props,
          x: shape.x,
          y: shape.y,
          width: shape.width,
          height: shape.height,
          ...(shape.rx !== undefined ? { rx: shape.rx } : {}),
        },
      };
  }
}
