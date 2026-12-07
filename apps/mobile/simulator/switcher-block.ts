// How the check "on iPhone, the app switcher covers Settings while JavaScript is blocked" decides
// from what it saw (#1160). It blocks the app's JavaScript, sends the app to the background, and
// reads the snapshot iOS saved for the app switcher. Only a snapshot saved before the block ended
// shows that native code drew the cover, so only such a snapshot is compared with the cover. A
// late one shows nothing either way: the check says so, blocks once more for longer, and fails
// when that snapshot is late too. Its unit test is test/switcher-block.test.ts.

/**
 * How long the check blocks JavaScript: first, then once more after a late snapshot. On #1160's
 * run, whose checks before it took 1,395 s and 1,306 s, iOS saved the snapshot 113 s after a 90 s
 * block began. The first block is more than twice that, and the second twice the first. The app's
 * probe blocks for at most 10 minutes (src/switcher-probe.ts).
 */
export const BLOCK_MS = [240_000, 480_000] as const;

/** One try: the probe's times for its block, and the snapshot iOS saved meanwhile. */
export type BlockTry = { startedAt: number; unblockAt: number; snapshot: { savedAt: number } };

type Annotate = (message: string, type: "notice") => Promise<unknown>;

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 23);
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const inTime = ({ unblockAt, snapshot }: BlockTry) => snapshot.savedAt < unblockAt;

/** A try's times in words: the block's, the snapshot's, and how far it was from the block's end. */
function times({ startedAt, unblockAt, snapshot: { savedAt } }: BlockTry): string {
  const gap =
    savedAt < unblockAt
      ? `${seconds(unblockAt - savedAt)} before the block ended`
      : `${seconds(savedAt - unblockAt)} after the block ended`;
  return (
    `JavaScript was blocked for ${Math.round((unblockAt - startedAt) / 1000)} s, ` +
    `from ${clock(startedAt)} to ${clock(unblockAt)} UTC, and iOS saved the snapshot at ` +
    `${clock(savedAt)} UTC, ${gap}`
  );
}

/**
 * Block JavaScript for the first time in `BLOCK_MS` with `block`, which sends the app to the
 * background and resolves with the probe's times and the snapshot. A snapshot in time goes to
 * `cover`, which throws when it isn't the cover. A late one is named in a notice and never goes to
 * `cover`; `again` brings the app back, and `block` runs once more for the second time. A second
 * late snapshot fails with both tries' times. Resolves with the try whose snapshot was compared.
 */
export async function coverWhileBlocked<T extends BlockTry>(
  block: (holdMs: number) => Promise<T>,
  {
    again,
    cover,
    annotate,
  }: {
    again: (late: T) => Promise<unknown>;
    cover: (snapshot: T["snapshot"]) => void;
    annotate: Annotate;
  },
): Promise<T> {
  const first = await block(BLOCK_MS[0]);
  if (inTime(first)) {
    cover(first.snapshot);
    return first;
  }
  await annotate(
    `The switcher snapshot was late, so it shows nothing about the cover: ${times(first)}. ` +
      `The check blocks once more, for ${BLOCK_MS[1] / 1000} s.`,
    "notice",
  );
  await again(first);
  const second = await block(BLOCK_MS[1]);
  const both = `First, ${times(first)}. Then, ${times(second)}.`;
  if (!inTime(second)) {
    const message =
      "The switcher snapshot was late both times, so neither shows whether native code drew " +
      `the cover. ${both}`;
    await annotate(message, "notice");
    throw new Error(message);
  }
  await annotate(`The switcher snapshot was in time with the longer block. ${both}`, "notice");
  cover(second.snapshot);
  return second;
}
