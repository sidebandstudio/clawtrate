import {
  AVATAR_MOTIONS,
  type AvatarMotionName,
  type AvatarScene,
  type AvatarShape,
} from "@clawtrate/core";
import { avatarValues } from "./avatar.ts";

function partMotion(shape: AvatarShape, ...names: AvatarMotionName[]): AvatarShape | undefined {
  if (shape.motion && names.includes(shape.motion)) return shape;
  if (shape.kind === "group")
    for (const child of shape.children) {
      const found = partMotion(child, ...names);
      if (found) return found;
    }
}

/** The body of a shared scene: it carries the whole-body motion, about a point on the grid. */
export function avatarBody(scene: AvatarScene): AvatarShape {
  return scene.root.children.find((child) => child.part === "creature") ?? scene.root;
}

/** The shape with only its eyes, each under the groups that place it. */
function onlyEyes(shape: AvatarShape): AvatarShape | undefined {
  if (shape.part === "eye") return shape;
  if (shape.kind !== "group") return;
  const children = shape.children.flatMap((child) => onlyEyes(child) ?? []);
  return children.length > 0 ? { ...shape, children } : undefined;
}

/**
 * Body motion, eyelid and the eyes the blink layer draws over the creature, from the shared scene.
 * Small faces can move as a single layer.
 */
export function avatarLayers(scene: AvatarScene, animate: boolean, reduce: boolean) {
  if (!animate || reduce) return {};
  const lid = partMotion(scene.root, "blink", "blink-large");
  return {
    body: avatarBody(scene).motion ?? partMotion(scene.root, "tilt", "lure-sway")?.motion,
    lid,
    // Only the eyes: anything else drawn a second time shows through itself as the layer fades,
    // as a Shellfolk's spots do.
    eyes: lid && onlyEyes(scene.root),
  };
}

/** Interpolation samples for one native-driven pass through the shared easing intervals. */
export function motionTrack(name: AvatarMotionName, ease: (t: number) => number) {
  const ats = AVATAR_MOTIONS[name].frames.map((frame) => frame.at);
  const times = [
    ...ats
      .slice(0, -1)
      .flatMap((at, i) =>
        Array.from({ length: 12 }, (_, step) => at + ((ats[i + 1]! - at) * step) / 12),
      ),
    1,
  ];
  return times.map((at) => {
    const { translate, rotate, scale } = avatarValues(name, at, ease);
    const [sx, sy] = typeof scale === "object" ? scale : [scale ?? 1, scale ?? 1];
    return { at, x: translate?.[0] ?? 0, y: translate?.[1] ?? 0, rotate: rotate ?? 0, sx, sy };
  });
}

export function replyMotion(
  arrived: boolean,
  ended: "completed" | "failed" | "stopped" | null,
  moving: boolean,
): "hop" | "bob" | undefined {
  if (!moving) return;
  return ended === "completed" ? "hop" : arrived || ended ? "bob" : undefined;
}
