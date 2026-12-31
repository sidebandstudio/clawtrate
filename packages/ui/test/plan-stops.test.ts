import { describe, expect, it } from "vitest";
import { planStop } from "../src/bots/plan-stops.ts";

describe("where the plan list stops", () => {
  // A plan 64 high, a heading, and a plan of the next group.
  const tops = [0, 82, 109];

  it("#6764: stops on a whole row or heading that leaves the chosen plan in view", () => {
    expect(planStop(tops, 128, { top: 109, bottom: 173 })).toBe(82);
    // A heading and its plan don't fit in a shorter list.
    expect(planStop(tops, 80, { top: 109, bottom: 173 })).toBe(109);
    expect(planStop(tops, 80, { top: 0, bottom: 64 })).toBe(0);
  });

  it("#6764: a plan taller than the list starts at its top, also with another after it", () => {
    expect(planStop([0, 64, 214], 80, { top: 64, bottom: 214 })).toBe(64);
    expect(planStop([0, 64], 80, { top: 64, bottom: 214 })).toBe(64);
  });
});
