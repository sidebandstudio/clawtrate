import { describe, expect, it } from "vitest";
import { followUnsent, holdFiles, holdWords } from "../src/unsent-here.ts";

describe("#4317: unsent work in the window", () => {
  it("#4317: tells main once when a composer starts and stops holding words or files", () => {
    const told: boolean[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    holdWords("a", true);
    holdWords("a", true);
    holdFiles("b", 2);
    holdWords("a", false);
    holdFiles("b", 0);
    stop();
    holdWords("a", true);
    holdWords("a", false);
    expect(told).toEqual([false, true, false]);
  });
});
