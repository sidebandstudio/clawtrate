// A creature (visual-language.md, section 5) from core's `avatarScene`, drawn
// with react-native-svg as `packages/ui/src/Avatar.tsx` draws it with SVG and
// CSS. Each moving part plays its keyframes from `AVATAR_MOTIONS`; with iOS's
// Reduce Motion on, nothing moves and a part with a still pose holds it.

import {
  AVATAR_EYE_CLIP,
  AVATAR_MOTIONS,
  avatarPose,
  avatarScene,
  encodeAvatarChoice,
  type AvatarChoice,
  type AvatarMotionName,
  type AvatarShape,
  type AvatarState,
  type AvatarVariation,
} from "@clawtrate/core";
import { memo, useEffect, useId, useMemo, useState, type ReactNode, type Ref } from "react";
import { Easing, View } from "react-native";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";
import {
  avatarElement,
  avatarFrame,
  avatarHold,
  fitTransform,
  type AvatarFrame,
  type AvatarSvgOptions,
} from "../presentation/avatar.ts";
import { useInFront, useReduceMotion } from "./motion.ts";
import { AvatarBlink, AvatarMotion } from "./AvatarMotion.tsx";
import { avatarBody, avatarLayers } from "../presentation/avatar-motion.ts";

type ShapeProps = {
  shape: AvatarShape;
  options: AvatarSvgOptions;
  closedEyes?: boolean | undefined;
};

function SvgElement({
  element,
  children,
}: {
  element: ReturnType<typeof avatarElement>;
  children?: ReactNode;
}) {
  if (!element) return null;
  switch (element.kind) {
    case "group":
      return <G {...element.props}>{children}</G>;
    case "path":
      return <Path {...element.props} />;
    case "circle":
      return <Circle {...element.props} />;
    case "ellipse":
      return <Ellipse {...element.props} />;
    case "rect":
      return <Rect {...element.props} />;
  }
}

function MotionElement({
  motion,
  shape,
  options,
  children,
}: ShapeProps & { motion: AvatarMotionName; children?: ReactNode }) {
  const delay = shape.delay ?? 0;
  const ease = useMemo(() => Easing.bezier(...AVATAR_MOTIONS[motion].easing), [motion]);
  const [frame, setFrame] = useState<AvatarFrame | undefined>(() =>
    avatarFrame(motion, 0, delay, ease),
  );
  useEffect(() => {
    const start = Date.now();
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous = avatarFrame(motion, 0, delay, ease);
    const tick = () => {
      const elapsed = Date.now() - start;
      const next = avatarFrame(motion, elapsed, delay, ease);
      if (next !== previous) {
        previous = next;
        setFrame(next);
      }
      // A held pose (most of a blink's loop) waits on a timer, so an idle
      // creature does not wake the JavaScript thread on every screen frame.
      const hold = avatarHold(motion, elapsed, delay);
      if (hold === Infinity) return;
      if (hold > 32) timer = setTimeout(tick, hold);
      else request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(request);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [motion, ease, delay]);
  return <SvgElement element={avatarElement(shape, options, frame)}>{children}</SvgElement>;
}

const ShapeElement = memo(function ShapeElement({ shape, options, closedEyes }: ShapeProps) {
  const lid = closedEyes && (shape.motion === "blink" || shape.motion === "blink-large");
  const element = avatarElement(
    shape,
    options,
    lid ? AVATAR_MOTIONS[shape.motion!].frames[2] : undefined,
  );
  if (!element) return null;
  const paint = shape.gradient && (
    <Defs>
      <LinearGradient
        id={`${options.clipId}-${shape.gradient.id}`}
        x1={shape.gradient.x1}
        y1={shape.gradient.y1}
        x2={shape.gradient.x2}
        y2={shape.gradient.y2}
      >
        {shape.gradient.stops.map(([offset, color, opacity]) => (
          <Stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />
        ))}
      </LinearGradient>
    </Defs>
  );
  const children =
    shape.kind === "group"
      ? shape.children.map((child, index) => (
          <ShapeElement key={index} shape={child} options={options} closedEyes={closedEyes} />
        ))
      : undefined;
  const drawn =
    options.moving && shape.motion ? (
      <MotionElement
        key={`${shape.motion}:${shape.delay ?? 0}`}
        motion={shape.motion}
        shape={shape}
        options={options}
      >
        {children}
      </MotionElement>
    ) : (
      <SvgElement element={element}>{children}</SvgElement>
    );
  return paint ? (
    <>
      {paint}
      {drawn}
    </>
  ) : (
    drawn
  );
});

/** How far a waiting creature's question may reach past the grid. */
const QUESTION_ROOM = 4;

/** A fitted creature from the shared avatar scene, drawn on its 40-unit grid. */
export function Creature({
  choice,
  variation,
  size,
  state = "idle",
  animate = true,
  native = false,
  centred = false,
  svgRef,
}: {
  choice: AvatarChoice;
  variation: AvatarVariation;
  size: number;
  state?: string;
  animate?: boolean;
  native?: boolean;
  /** Drawn large with no round crop: the body on the centre line (`AvatarSceneOptions`). */
  centred?: boolean;
  svgRef?: Ref<Svg>;
}) {
  const clipId = `av${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const front = useInFront(animate);
  const reduce = useReduceMotion(front);
  const pose = avatarPose(state);
  // The pose before this one: leaving working, the laptop is put away as the next pose starts.
  const [shown, setShown] = useState<{ pose: AvatarState; from: AvatarState | null }>({
    pose,
    from: null,
  });
  if (shown.pose !== pose) setShown({ pose, from: shown.pose });
  const scene = useMemo(
    () => avatarScene(choice, pose, variation, { centred, from: shown.from }),
    [choice, pose, variation, centred, shown.from],
  );
  const moving = front && !reduce && !native;
  const options = useMemo(
    () => ({ size, clipId, muted: scene.muted, moving }),
    [size, clipId, scene.muted, moving],
  );

  const unit = size / 40;
  // An Svg clips at its edge: a centred creature's overhang and a waiting one's question get room
  // past the square. Its box and centre stay.
  const room = pose === "waiting" ? QUESTION_ROOM : 0;
  const over = Math.max(scene.overhang ?? 0, room);
  const svg = (id: string, eyes?: AvatarShape) => (
    <Svg
      ref={eyes ? undefined : svgRef}
      width={size + 2 * over * unit}
      height={size + 2 * room * unit}
      viewBox={`${-over} ${-room} ${40 + 2 * over} ${40 + 2 * room}`}
    >
      <Defs>
        {Object.entries(AVATAR_EYE_CLIP).map(([name, r]) => (
          <ClipPath key={name} id={`${id}-${name}`}>
            <Circle r={r} />
          </ClipPath>
        ))}
      </Defs>
      <G transform={fitTransform(scene)}>
        {/* A new choice or state draws afresh: react-native-svg on iOS keeps a
            transform, stroke width or dash whose prop is removed, so an
            element reused from the previous scene could keep its old pose. */}
        <ShapeElement
          key={`${encodeAvatarChoice(choice)}/${scene.state}`}
          shape={eyes ?? scene.root}
          options={eyes ? { ...options, clipId: id } : options}
          closedEyes={eyes !== undefined}
        />
      </G>
    </Svg>
  );
  // The larger drawing is centred in a box of the creature's size, so the Svg takes no style.
  const boxed = (drawing: ReactNode) =>
    over > 0 ? (
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        {drawing}
      </View>
    ) : (
      drawing
    );
  const { body, lid, eyes } = avatarLayers(scene, native && front, reduce);
  const picture = boxed(svg(clipId));
  const blink = lid?.motion;
  const layered =
    (blink === "blink" || blink === "blink-large") && eyes ? (
      <View style={{ width: size, height: size }}>
        {picture}
        <AvatarBlink name={blink} delay={lid?.delay ?? 0}>
          {boxed(svg(`${clipId}lid`, eyes))}
        </AvatarBlink>
      </View>
    ) : (
      picture
    );
  if (!body) return layered;
  // The body moves on the grid, so its origin and steps are in grid units.
  const [x, y] = avatarBody(scene).origin ?? [20, 20];
  return (
    <AvatarMotion
      name={body}
      unit={unit}
      origin={[x * unit, y * unit, 0]}
      repeat={!AVATAR_MOTIONS[body].once}
    >
      {layered}
    </AvatarMotion>
  );
}
