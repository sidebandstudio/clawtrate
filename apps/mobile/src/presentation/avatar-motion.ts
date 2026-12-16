import {
  AVATAR_MOTIONS,
  type AvatarMotionName,
  type AvatarScene,
  type AvatarShape,
} from "@clawtrate/core";

function partMotion(shape: AvatarShape, ...names: AvatarMotionName[]): AvatarShape | undefined {
  if (shape.motion && names.includes(shape.motion)) return shape;
  if (shape.kind === "group")
    for (const child of shape.children) {
      const found = partMotion(child, ...names);
      if (found) return found;
    }
}

/** Body motion and eyelid from the shared scene. Small faces can move as a single layer. */
export function avatarLayers(scene: AvatarScene, animate: boolean, reduce: boolean) {
  if (!animate || reduce) return {};
  return {
    body: scene.root.motion ?? partMotion(scene.root, "tilt", "lure-sway", "typing")?.motion,
    lid: partMotion(scene.root, "blink", "blink-large"),
  };
}

/** Interpolation samples for one native-driven pass through the shared easing intervals. */
export function motionTrack(name: AvatarMotionName, ease: (t: number) => number) {
  const frames = AVATAR_MOTIONS[name].frames;
  return [
    ...frames.slice(0, -1).flatMap((from, i) => {
      const to = frames[i + 1]!;
      return Array.from({ length: 12 }, (_, step) => {
        const t = step / 12;
        const mix = (a: number, b: number) => a + (b - a) * ease(t);
        return {
          at: from.at + (to.at - from.at) * t,
          x: mix(from.translate?.[0] ?? 0, to.translate?.[0] ?? 0),
          y: mix(from.translate?.[1] ?? 0, to.translate?.[1] ?? 0),
          rotate: mix(from.rotate ?? 0, to.rotate ?? 0),
          scale: mix(from.scale ?? 1, to.scale ?? 1),
        };
      });
    }),
    {
      at: 1,
      x: frames.at(-1)?.translate?.[0] ?? 0,
      y: frames.at(-1)?.translate?.[1] ?? 0,
      rotate: frames.at(-1)?.rotate ?? 0,
      scale: frames.at(-1)?.scale ?? 1,
    },
  ];
}

export function replyMotion(
  arrived: boolean,
  ended: "completed" | "failed" | "stopped" | null,
  moving: boolean,
): "hop" | "bob" | undefined {
  if (!moving) return;
  return ended === "completed" ? "hop" : arrived || ended ? "bob" : undefined;
}
