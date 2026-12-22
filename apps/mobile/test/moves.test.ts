// When the Simulator checks say an avatar moves or stands still (#500). F-020 failed once. The
// likely cause: eight seconds of whole-screen frames on a loaded runner compared only one frame with
// the first, and a frame of the working pose looks like the first about one time in seven. The failed
// run's log holds no frame times, and later runs' do (`lookWords`): a frame took 3 to 13 s. An
// animation that stalled under load isn't ruled out. `moves` now compares MOVES_FRAMES frames over
// MOVES_MIN_MS after the first at the least, and stops at MOVES_LIMIT_MS.

import {
  AVATAR_FAMILIES,
  AVATAR_MOTIONS,
  avatarScene,
  avatarVariation,
  firstChoice,
  type AvatarMotionName,
  type AvatarShape,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  lookAgain,
  lookWords,
  MOTION_TOLERANCE,
  MOVES_FRAMES,
  MOVES_LIMIT_MS,
  MOVES_MIN_MS,
  stillWords,
  WORKING_LOOP_MS,
  type Look,
} from "../simulator/harness.ts";
import { avatarHold } from "../src/presentation/avatar.ts";

/** A region's channels in the first frame. */
const FIRST = [40, 80, 120, 200, 200, 200];
/** The region again, one channel `by` away from the first. */
const off = (by: number) => FIRST.map((value, i) => (i === 4 ? value - by : value));

/**
 * The looks `moves` takes over frames that end at `times` (ms after the first began), each `by`
 * away from the first, up to and with the first answer. The first frame took `firstMs`.
 */
function looks(times: number[], by: (frame: number) => number = () => 0, firstMs = 0): Look[] {
  const seen: Look[] = [];
  let look: Look = { firstMs, frames: 0, ms: firstMs, largest: 0, answer: undefined };
  for (const [frame, ms] of times.entries()) {
    look = lookAgain(look, FIRST, off(by(frame)), ms);
    seen.push(look);
    if (look.answer) break;
  }
  return seen;
}

/** Frames every `each` ms after `from`, up to `until` more. */
const every = (each: number, until = 2 * MOVES_LIMIT_MS, from = 0) =>
  Array.from({ length: Math.floor(until / each) }, (_, i) => from + (i + 1) * each);

describe("lookAgain", () => {
  it("says moved at the first frame that differs by more than the tolerance", () => {
    const seen = looks(every(1_500), (frame) => (frame === 1 ? MOTION_TOLERANCE + 1 : 3));
    expect(seen.at(-1)).toEqual({ firstMs: 0, frames: 2, ms: 3_000, largest: 25, answer: "moved" });
    expect(seen[0]!.answer).toBeUndefined();
  });

  it("takes a difference of the tolerance or less for the same picture", () => {
    const seen = looks(every(1_000), () => MOTION_TOLERANCE);
    expect(seen.at(-1)).toMatchObject({ largest: MOTION_TOLERANCE, answer: "still" });
  });

  it("on a fast runner says still after MOVES_MIN_MS, as before, with many more frames", () => {
    const seen = looks(every(400));
    expect(seen.at(-1)).toMatchObject({
      frames: 20,
      ms: MOVES_MIN_MS,
      largest: 0,
      answer: "still",
    });
    expect(seen.slice(0, -1).every((look) => look.answer === undefined)).toBe(true);
  });

  it("on a slow runner keeps looking past MOVES_MIN_MS until it has MOVES_FRAMES frames", () => {
    // Four seconds a frame: the eight seconds alone would have compared two.
    const seen = looks(every(4_000));
    expect(seen.map((look) => look.answer)).toEqual([
      ...Array<undefined>(MOVES_FRAMES - 1).fill(undefined),
      "still",
    ]);
    expect(seen.at(-1)).toMatchObject({ frames: MOVES_FRAMES, ms: 24_000 });
  });

  it("on a slow runner finds motion in a frame the eight seconds alone would not have reached", () => {
    const seen = looks(every(4_000), (frame) => (frame === 4 ? 60 : 0));
    expect(seen.at(-1)).toMatchObject({ frames: 5, ms: 20_000, largest: 60, answer: "moved" });
  });

  it("stops at MOVES_LIMIT_MS however few frames it has", () => {
    const seen = looks(every(50_000));
    expect(seen.at(-1)).toMatchObject({ frames: 3, ms: 150_000, largest: 0, answer: "still" });
    expect(seen[1]).toMatchObject({ ms: 100_000, answer: undefined });
  });

  it("reaches MOVES_FRAMES at the pace a hosted runner's slowest look had", () => {
    // #1204's run: the first frame took 19.2 s and the second 13.1 s more.
    const seen = looks(every(13_100, MOVES_LIMIT_MS, 19_200), () => 0, 19_200);
    expect(seen.at(-1)).toMatchObject({ frames: MOVES_FRAMES, ms: 97_800, answer: "still" });
  });

  it("starts MOVES_MIN_MS after the first frame, however long that took", () => {
    // A first frame of 7 s, then frames every 250 ms: six of them by 8.5 s, too soon.
    const seen = looks(every(250, MOVES_LIMIT_MS, 7_000), () => 0, 7_000);
    expect(seen.at(-1)).toMatchObject({ frames: 32, ms: 7_000 + MOVES_MIN_MS, answer: "still" });
  });

  it("counts MOVES_LIMIT_MS from before the first frame", () => {
    // A first frame 5 s before the limit, then frames every second: the limit comes 5 s after it.
    const seen = looks(every(1_000, 10_000, 115_000), () => 0, 115_000);
    expect(seen.at(-1)).toEqual({
      firstMs: 115_000,
      frames: 5,
      ms: MOVES_LIMIT_MS,
      largest: 0,
      answer: "still",
    });
  });

  it("keeps the largest difference it saw, not the last", () => {
    const seen = looks(every(2_000), (frame) => [3, 11, 2, 0, 5, 1][frame] ?? 0);
    expect(seen.at(-1)).toMatchObject({ largest: 11, answer: "still" });
  });

  // F-017 looks at an avatar Reduce Motion holds still and expects still: frames that never
  // differ say so by MOVES_MIN_MS on a runner fast enough for MOVES_FRAMES in that time, by
  // MOVES_FRAMES frames on a slower one, and by MOVES_LIMIT_MS on any.
  it.each([250, 1_000, 2_000, 5_000, 13_000, 20_000, 50_000])(
    "says still when nothing moves, with frames of %i ms, as soon as its bounds allow",
    (each) => {
      const end = looks(every(each)).at(-1)!;
      expect(end.answer).toBe("still");
      const due = Math.min(Math.max(MOVES_MIN_MS, MOVES_FRAMES * each), MOVES_LIMIT_MS);
      expect(end.ms).toBeGreaterThanOrEqual(due);
      expect(end.ms).toBeLessThan(due + each);
    },
  );
});

describe("lookWords", () => {
  it("says the answer, the frames, how long they and the first took, and the largest difference", () => {
    const look: Look = { firstMs: 4_210, frames: 2, ms: 11_960, largest: 187, answer: "moved" };
    expect(lookWords(look)).toBe(
      "The avatar moved: 3 frames over 12.0 s, the first in 4.2 s, the largest difference 187.",
    );
    expect(lookWords({ ...look, largest: 3, answer: "still" })).toBe(
      "The avatar stood still: 3 frames over 12.0 s, the first in 4.2 s, the largest difference 3.",
    );
  });
});

describe("stillWords", () => {
  const look: Look = { firstMs: 1_200, frames: 6, ms: 24_350, largest: 9, answer: "still" };

  it("says how many frames over how long, the largest difference, and that the avatar still worked", () => {
    expect(stillWords(look, true)).toBe(
      "The avatar did not move: 7 frames over 24.4 s, none of the 6 after the first more than 24 " +
        "from it in any channel (the largest difference was 9). It was still avatar-working on " +
        "screen afterwards.",
    );
  });

  it("tells a bot that stopped working from an avatar that stood still", () => {
    expect(stillWords(look, false)).toMatch(
      /It was no longer avatar-working on screen afterwards: the bot had stopped working\.$/,
    );
  });
});

describe("what MOVES_FRAMES is sized for", () => {
  const motions = (shape: AvatarShape): Array<{ motion: AvatarMotionName; delay: number }> => [
    ...(shape.motion ? [{ motion: shape.motion, delay: shape.delay ?? 0 }] : []),
    ...(shape.kind === "group" ? shape.children.flatMap(motions) : []),
  ];

  // MOVES_FRAMES is sized for a loop that repeats within WORKING_LOOP_MS with a body that never
  // holds a pose, and the random pause before each frame spreads the frames over one such loop.
  it.each([...AVATAR_FAMILIES])(
    "a %s's working pose loops within WORKING_LOOP_MS and its typing body never holds a pose",
    (family) => {
      const scene = avatarScene(firstChoice(family, "orchid"), "working", avatarVariation("x"));
      const moving = motions(scene.root);
      expect(moving.length).toBeGreaterThan(0);
      for (const { motion } of moving)
        // The laptop is set down and opened once, before a look can start.
        if (!AVATAR_MOTIONS[motion].once)
          expect(WORKING_LOOP_MS % AVATAR_MOTIONS[motion].duration, motion).toBe(0);
      const body = moving.find(({ motion }) => motion === "typing")!;
      for (let at = 0; at < WORKING_LOOP_MS; at += 10)
        expect(avatarHold("typing", at, body.delay), `typing at ${at} ms`).toBe(0);
    },
  );
});
