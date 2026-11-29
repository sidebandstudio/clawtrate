// What a wait in the Simulator checks says when it runs out (#1218).

import { describe, expect, it } from "vitest";
import { until, whereAre } from "../simulator/harness.ts";

const box = (y1: number, y2: number) => [{ x1: 24, y1, x2: 300, y2, text: "" }];

// A limit already over, so each wait reads once.
describe("until", () => {
  it("says what it waited for, as it was at the last read when given as a function", async () => {
    let reads = 0;
    const failed = until(
      () => `the rows: read ${reads} times`,
      async () => {
        reads += 1;
        return null;
      },
      -1,
    );
    await expect(failed).rejects.toThrow(/^Timed out waiting for the rows: read 1 times$/);
    await expect(until("the rows", async () => null, -1)).rejects.toThrow(
      /^Timed out waiting for the rows$/,
    );
  });

  it("gives what the check gave", async () => {
    await expect(until("the rows", async () => 7, -1)).resolves.toBe(7);
  });
});

describe("whereAre", () => {
  it("says where two elements are, or that one isn't on screen", () => {
    const at = new Map([
      ["bot-name-otto", box(640, 714)],
      ["bot-time-otto", box(880, 931)],
      ["bot-name-pip", box(300, 374)],
    ]);
    expect(whereAre(at, "bot-name-otto", "bot-time-otto")).toBe(
      "bot-name-otto from 640 to 714 and bot-time-otto from 880 to 931",
    );
    expect(whereAre(at, "bot-name-pip", "bot-time-pip")).toBe(
      "bot-name-pip from 300 to 374 and no bot-time-pip",
    );
    expect(whereAre(new Map(), "bot-name-otto", "bot-time-otto")).toBe(
      "no bot-name-otto and no bot-time-otto",
    );
  });
});
