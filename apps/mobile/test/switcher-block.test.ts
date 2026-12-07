// How the check "on iPhone, the app switcher covers Settings while JavaScript is blocked" decides
// from its times (#1160). On #1160's run iOS saved the snapshot 23 s after JavaScript's block
// ended, on a slow runner. The Simulator meets that only by chance, so each case is proven here,
// with stand-ins for the block, the cover and the run's notices, at fixed clock times.

import { describe, expect, it } from "vitest";
import { BLOCK_MS, coverWhileBlocked } from "../simulator/switcher-block.ts";
import { LONGEST_BLOCK_MS } from "../src/switcher-probe.ts";

/** When the first block begins, 19:37:34.200 UTC, and the second, ten minutes later. */
const STARTS = [Date.UTC(2026, 10, 28, 19, 37, 34, 200), Date.UTC(2026, 10, 28, 19, 47, 34, 200)];
const NOT_COVER = "The snapshot is not the cover.";

/** A snapshot iOS saves `savedMs` after its block begins, showing the cover or not. */
type Shot = { savedMs: number; covered: boolean };
const late = (covered = true): Shot => ({ savedMs: BLOCK_MS[0] + 23_092, covered });
const inTime = (covered = true): Shot => ({ savedMs: 30_000, covered });

/**
 * `coverWhileBlocked` with stand-ins: each block begins at its time in `STARTS`, lasts as long as
 * asked, and gives the next of `shots`. `log` holds what happened in order: each block's hold,
 * each return of the app, and each snapshot compared with the cover, by its try.
 */
function check(...shots: Shot[]) {
  const log: string[] = [];
  const notices: string[] = [];
  let tries = 0;
  const done = coverWhileBlocked(
    async (holdMs) => {
      const at = tries;
      const shot = shots[at];
      const startedAt = STARTS[at];
      tries += 1;
      log.push(`block ${holdMs}`);
      if (!shot || startedAt === undefined) throw new Error(`blocked ${tries} times`);
      return {
        startedAt,
        unblockAt: startedAt + holdMs,
        snapshot: { savedAt: startedAt + shot.savedMs, covered: shot.covered, at },
      };
    },
    {
      again: async (previous) => log.push(`again after ${previous.snapshot.at}`),
      cover: (snapshot) => {
        log.push(`cover ${snapshot.at}`);
        if (!snapshot.covered) throw new Error(NOT_COVER);
      },
      annotate: async (message, type) => notices.push(`${type}: ${message}`),
    },
  );
  return { done, log, notices };
}

const FIRST_LATE =
  "JavaScript was blocked for 240 s, from 19:37:34.200 to 19:41:34.200 UTC, and iOS saved the " +
  "snapshot at 19:41:57.292 UTC, 23.1 s after the block ended";
const LATE_NOTICE = `notice: The switcher snapshot was late, so it shows nothing about the cover: ${FIRST_LATE}. The check blocks once more, for 480 s.`;
const SECOND_IN_TIME =
  "JavaScript was blocked for 480 s, from 19:47:34.200 to 19:55:34.200 UTC, and iOS saved the " +
  "snapshot at 19:48:04.200 UTC, 450.0 s before the block ended";

describe("the Settings switcher check", () => {
  it("blocks for 240 s, then once more for 480 s, both within the probe's longest block", () => {
    expect(BLOCK_MS).toEqual([240_000, 480_000]);
    for (const ms of BLOCK_MS) expect(ms).toBeLessThanOrEqual(LONGEST_BLOCK_MS);
  });

  it("compares a snapshot in time with the cover, blocks once, and gives no notice", async () => {
    const { done, log, notices } = check(inTime());
    await expect(done).resolves.toMatchObject({ snapshot: { at: 0 } });
    expect(log).toEqual(["block 240000", "cover 0"]);
    expect(notices).toEqual([]);
  });

  it("fails when a snapshot in time is not the cover", async () => {
    const { done, log, notices } = check(inTime(false));
    await expect(done).rejects.toThrow(NOT_COVER);
    expect(log).toEqual(["block 240000", "cover 0"]);
    expect(notices).toEqual([]);
  });

  it("doesn't compare a late snapshot, says how late, brings the app back and blocks once more for longer, and compares that snapshot in time", async () => {
    const { done, log, notices } = check(late(), inTime());
    await expect(done).resolves.toMatchObject({ snapshot: { at: 1 } });
    expect(log).toEqual(["block 240000", "again after 0", "block 480000", "cover 1"]);
    expect(notices).toEqual([
      LATE_NOTICE,
      `notice: The switcher snapshot was in time with the longer block. First, ${FIRST_LATE}. Then, ${SECOND_IN_TIME}.`,
    ]);
  });

  it("fails when the snapshot is late again, with both tries' times, comparing neither and blocking no third time", async () => {
    const { done, log, notices } = check(late(), { savedMs: BLOCK_MS[1] + 5_000, covered: true });
    const failure =
      "The switcher snapshot was late both times, so neither shows whether native code drew the " +
      `cover. First, ${FIRST_LATE}. Then, JavaScript was blocked for 480 s, from 19:47:34.200 ` +
      "to 19:55:34.200 UTC, and iOS saved the snapshot at 19:55:39.200 UTC, 5.0 s after the block ended.";
    await expect(done).rejects.toThrow(new Error(failure));
    expect(log).toEqual(["block 240000", "again after 0", "block 480000"]);
    expect(notices).toEqual([LATE_NOTICE, `notice: ${failure}`]);
  });

  it("fails when the snapshot in time with the longer block is not the cover", async () => {
    const { done, log } = check(late(), inTime(false));
    await expect(done).rejects.toThrow(NOT_COVER);
    expect(log).toEqual(["block 240000", "again after 0", "block 480000", "cover 1"]);
  });

  it("doesn't fail on a late snapshot that isn't the cover: the longer block's snapshot decides", async () => {
    const { done, log } = check(late(false), inTime());
    await expect(done).resolves.toMatchObject({ snapshot: { at: 1 } });
    expect(log).toEqual(["block 240000", "again after 0", "block 480000", "cover 1"]);
  });

  it("takes a snapshot saved as the block ends as late", async () => {
    const { done, log, notices } = check({ savedMs: BLOCK_MS[0], covered: true }, inTime());
    await expect(done).resolves.toMatchObject({ snapshot: { at: 1 } });
    expect(log).toEqual(["block 240000", "again after 0", "block 480000", "cover 1"]);
    expect(notices[0]).toContain("19:41:34.200 UTC, 0.0 s after the block ended");
  });
});
