import {
  AVATAR_COLORS,
  AVATAR_FAMILIES,
  AVATAR_FINE_MIN_PX,
  AVATAR_MOTIONS,
  AVATAR_STATES,
  avatarScene,
  avatarVariation,
  firstChoice,
  type AvatarMotionName,
  type AvatarShape,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  avatarElement,
  avatarFrame,
  avatarHold,
  fitTransform,
} from "../src/presentation/avatar.ts";

import { avatarLayers, motionTrack, replyMotion } from "../src/presentation/avatar-motion.ts";

const options = { size: 44, clipId: "test", muted: false, moving: false };
const linear = (progress: number) => progress;

function allShapes(shape: AvatarShape): AvatarShape[] {
  return shape.kind === "group" ? [shape, ...shape.children.flatMap(allShapes)] : [shape];
}

describe("the native avatar scene", () => {
  it("maps every family and pose to SVG elements, with the shared fit and native eye clips", () => {
    for (const family of AVATAR_FAMILIES) {
      for (const state of AVATAR_STATES) {
        const scene = avatarScene(firstChoice(family, "sky"), state, avatarVariation("pip"));
        expect(fitTransform(scene)).toBe(
          `translate(${scene.shift.join(" ")}) translate(20 20) scale(${scene.fit}) translate(-20 -20)`,
        );
        for (const shape of allShapes(scene.root)) {
          const element = avatarElement(shape, options);
          expect(element?.kind).toBe(shape.kind);
          if (shape.clip) expect(element?.props.clipPath).toBe(`url(#test-${shape.clip})`);
        }
      }
    }
    expect(
      avatarElement({ kind: "rect", x: 1, y: 2, width: 3, height: 4, rx: 1 }, options),
    ).toMatchObject({
      kind: "rect",
      props: { x: 1, y: 2, width: 3, height: 4, rx: 1 },
    });
  });

  it("drops only fine marks below the desktop threshold", () => {
    const scene = avatarScene(firstChoice("shellfolk", "sky"), "waiting", avatarVariation("otto"));
    const shapes = allShapes(scene.root);
    expect(shapes.filter((shape) => shape.fine).map((shape) => shape.part)).toEqual([
      "glint",
      "glint",
      "pattern",
    ]);
    for (const shape of shapes) {
      expect(avatarElement(shape, { ...options, size: AVATAR_FINE_MIN_PX - 1 }) === null).toBe(
        shape.fine === true,
      );
      expect(avatarElement(shape, { ...options, size: AVATAR_FINE_MIN_PX })).not.toBeNull();
    }
  });

  it("mutes fills and strokes while retaining the scene's opacity and paint inheritance", () => {
    expect(
      avatarElement(
        {
          kind: "path",
          d: "M2 3L4 5",
          fill: "none",
          stroke: AVATAR_COLORS.sky,
          strokeWidth: 2,
          round: true,
          opacity: 0.8,
        },
        { ...options, muted: true },
      ),
    ).toMatchObject({
      kind: "path",
      props: {
        d: "M2 3L4 5",
        fill: "none",
        stroke: "#6d96a9",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        opacity: 0.8,
      },
    });
  });

  it("holds the pose rotation with Reduce Motion and places rotation and scale about the origin", () => {
    const arm: AvatarShape = {
      kind: "group",
      children: [],
      origin: [10, 20],
      rotate: -37,
      motion: "knock",
      transform: "translate(4 5)",
    };
    expect(avatarElement(arm, options)?.props.transform).toBe(
      "translate(10 20) rotate(-37) translate(-10 -20) translate(4 5)",
    );
    expect(
      avatarElement(
        arm,
        { ...options, moving: true },
        { translate: [1, 2], rotate: 30, scale: 1.5 },
      )?.props.transform,
    ).toBe(
      "translate(1 2) translate(10 20) rotate(30) scale(1.5 1.5) translate(-10 -20) translate(4 5)",
    );
    expect(
      avatarElement(arm, { ...options, moving: true }, { scale: [1.1, 0.84] })?.props.transform,
    ).toBe("translate(10 20) rotate(-37) scale(1.1 0.84) translate(-10 -20) translate(4 5)");
  });

  it("converts a snapping claw's normalized dashes and keeps a fixed-width lure ring", () => {
    const claw: AvatarShape = { kind: "circle", cx: 4, cy: 5, r: 3, dash: [78, 22] };
    const { props } = avatarElement(
      claw,
      { ...options, moving: true },
      { dash: [97, 3], dashOffset: 9.5 },
    )!;
    expect(props.strokeDasharray?.[0]).toBeCloseTo(0.97 * 2 * Math.PI * claw.r);
    expect(props.strokeDasharray?.[1]).toBeCloseTo(0.03 * 2 * Math.PI * claw.r);
    expect(props.strokeDashoffset).toBeCloseTo(0.095 * 2 * Math.PI * claw.r);
    expect(avatarElement({ ...claw, fixedStroke: true }, options)?.props.vectorEffect).toBe(
      "non-scaling-stroke",
    );
  });

  it("samples each shared motion through its loop, including delayed blinks and staggered claws", () => {
    for (const [name, motion] of Object.entries(AVATAR_MOTIONS)) {
      const key = name as AvatarMotionName;
      // A loop starts again; a motion that plays once stays as it ended.
      const { at: _at, ...values } = motion.once ? motion.frames.at(-1)! : motion.frames[0]!;
      expect(avatarFrame(key, motion.duration, 0, linear)).toEqual(values);
      const times = motion.frames
        .slice(1)
        .map((frame, i) => ((motion.frames[i]!.at + frame.at) / 2) * motion.duration);
      for (const time of times) {
        const frame = avatarFrame(key, time, 0, linear);
        expect(frame).toBeDefined();
        expect(
          Object.values(frame!)
            .flat()
            .filter((value) => value !== undefined)
            .every(Number.isFinite),
        ).toBe(true);
      }
    }
    expect(avatarFrame("blink", 800, 801, linear)).toBeUndefined();
    expect(avatarFrame("blink", 10, 0, linear)).toEqual(avatarFrame("blink", 500, 0, linear));
    // The right arm a beat ahead: up on the keys at 9% of the loop.
    expect(
      avatarFrame("patter-right", 0, -0.09 * AVATAR_MOTIONS["patter-right"].duration, linear),
    ).toEqual({ rotate: 42 });
    // A value a keyframe leaves out runs on from the keyframes either side that give it, as in CSS.
    const setDown = avatarFrame("set-down", 0.25 * AVATAR_MOTIONS["set-down"].duration, 0, linear)!;
    expect(setDown.opacity).toBe(1);
    expect(setDown.translate![1]).toBeCloseTo(2 - (2.6 * 0.25) / 0.59);
    // A question waits unseen through its delay, then pops up.
    expect(avatarFrame("hello", 50, 110, linear)).toEqual({ opacity: 0, scale: 0.25 });
    expect(avatarFrame("bob", 150, 0, (x) => x * x)?.translate).toEqual([0, -0.35]);
  });

  it("sleeps through a delay and a held pose, and not while a part moves", () => {
    const { duration } = AVATAR_MOTIONS.blink;
    // Before its delay, then the open eye until the lid starts down at 91%.
    expect(avatarHold("blink", 800, 1200)).toBe(400);
    expect(avatarHold("blink", 0, 0)).toBeCloseTo(0.91 * duration);
    expect(avatarHold("blink", 0.92 * duration, 0)).toBe(0);
    expect(avatarHold("blink", 0.98 * duration, 0)).toBeCloseTo(0.02 * duration);
    // The next loop starts held again.
    expect(avatarHold("blink", duration + 100, 0)).toBeCloseTo(0.91 * duration - 100);
    // A hop moves until it settles, then holds for good; a bob and typing never rest.
    expect(avatarHold("hop", 0.5 * AVATAR_MOTIONS.hop.duration, 0)).toBe(0);
    expect(avatarHold("hop", AVATAR_MOTIONS.hop.duration, 0)).toBe(Infinity);
    expect(avatarHold("bob", 100, 0)).toBe(0);
    expect(avatarHold("typing", 100, -300)).toBe(0);
    // A laptop set down moves until it lands, then holds for good, so nothing wakes for it again.
    const { duration: setDown } = AVATAR_MOTIONS["set-down"];
    expect(avatarHold("set-down", 0.5 * setDown, 0)).toBe(0);
    expect(avatarHold("set-down", setDown, 0)).toBe(Infinity);
    const { at: _at, ...landed } = AVATAR_MOTIONS["set-down"].frames.at(-1)!;
    expect(avatarFrame("set-down", 3 * setDown, 0, linear)).toEqual(landed);
  });
});

describe("the phone's creature motions", () => {
  it.each([
    ["clawling", "idle", undefined, "blink"],
    ["clawling", "thinking", "sway", undefined],
    ["shellfolk", "thinking", "tilt", undefined],
    ["lantern", "thinking", "lure-sway", undefined],
    ["clawling", "working", "typing", undefined],
    ["shellfolk", "working", "typing", undefined],
    ["lantern", "working", "typing", undefined],
    ["clawling", "waiting", "ask", "blink"],
    ["clawling", "blocked", undefined, undefined],
    ["clawling", "done", "hop", undefined],
  ] as const)(
    "uses the shared %s %s motion and holds its pose with Reduce Motion",
    (family, pose, body, lid) => {
      const scene = avatarScene(firstChoice(family, "sky"), pose, avatarVariation("pip"));
      const active = avatarLayers(scene, true, false);
      expect([active.body, active.lid?.motion]).toEqual([body, lid]);
      expect(avatarLayers(scene, true, true)).toEqual({});
      expect(avatarLayers(scene, false, false)).toEqual({});
    },
  );

  it("#1810: the blink layer draws only the eyes, each in its place, so a spotted Shellfolk's spots are painted once", () => {
    // Each mark a shape draws, under the groups it is drawn in, without their other children.
    const marks = (shape: AvatarShape, above: AvatarShape[] = []): AvatarShape[][] =>
      shape.kind === "group"
        ? shape.children.flatMap((child) => marks(child, [...above, { ...shape, children: [] }]))
        : [[...above, shape]];
    for (const pose of ["idle", "waiting"] as const) {
      const choice = { family: "shellfolk", shell: "spotted", color: "sky" } as const;
      const scene = avatarScene(choice, pose, avatarVariation("pip"));
      const drawn = marks(scene.root);
      expect(drawn.some((mark) => mark.some((shape) => shape.part === "spots"))).toBe(true);
      const { lid, eyes } = avatarLayers(scene, true, false);
      const layer = eyes && marks(eyes);
      expect(layer).toEqual(drawn.filter((mark) => mark.some((shape) => shape.part === "eye")));
      expect(layer?.map((mark) => mark.at(-1))).toContain(lid);
    }
  });

  it("moves once for an incoming reply or a run end and stays still with Reduce Motion", () => {
    expect(replyMotion(false, null, true)).toBeUndefined();
    expect(replyMotion(true, null, true)).toBe("bob");
    expect(replyMotion(true, "completed", true)).toBe("hop");
    expect(replyMotion(false, "failed", true)).toBe("bob");
    expect(replyMotion(false, "stopped", true)).toBe("bob");
    expect(replyMotion(true, "completed", false)).toBeUndefined();
    expect(replyMotion(true, null, false)).toBeUndefined();
  });

  it("uses the shared hop's timing, stretching across and down apart, and its resting pose", () => {
    const track = motionTrack("hop", (time) => time);
    expect(track.find(({ at }) => at === 0.15)).toMatchObject({ y: 0, sx: 1.1, sy: 0.84 });
    expect(track.find(({ at }) => at === 0.34)).toMatchObject({ y: -4.3, sx: 0.95, sy: 1.07 });
    expect(track.at(-1)).toEqual({ at: 1, x: 0, y: 0, rotate: 0, sx: 1, sy: 1 });
  });
});
