// The way to one message far back in a chat longer than it can be shown, and two windows on one
// such chat: the rules the chat and Search go by, against a real engine in this process. Each read
// is one the chat would make, and the number of them has an end.
import { expect, it } from "vitest";
import { type Peer } from "../../engine-client/test/engine.ts";
import {
  chat,
  COUNT,
  longChat,
  parts,
  reader,
  readOn,
  shown,
} from "../../engine-client/test/long-chat.ts";
import { itemOf } from "../src/search/rules.ts";
import { searchWay } from "../src/find-history.ts";
import { byItself, goesUp, seekOn, type SeekWay, type Way } from "../src/read-back.ts";

/** More than every page of the chat: a search still at it then has no end. */
const ENDLESS = 30;

const read = (me: Peer, key: string, way: Way) =>
  me.apply({ type: "loadEarlier", key, ...(chat(me, key).earlierLimit && { way }) });

/** The reads the chat makes for a message, begun `first`, until it is held or there is no way on. */
async function seek(me: Peer, key: string, id: string, first: SeekWay) {
  let way: SeekWay | null = first;
  for (let reads = 0; reads < ENDLESS; reads += 1) {
    if (shown(me, key).includes(id)) return { found: true, reads };
    const { gapBefore } = chat(me, key);
    way = seekOn({ gap: gapBefore !== undefined, up: goesUp(chat(me, key)) }, way);
    if (way === null) return { found: false, reads };
    await read(me, key, way);
  }
  return { found: false, reads: Infinity };
}

it("#5979: a quote pressed at the end reaches a message 350 back, and one that is gone has an end", async () => {
  const { key, ids, address } = await longChat();
  const me = await reader(address, key);
  expect(await seek(me, key, ids[99]!, "up")).toEqual({ found: true, reads: expect.any(Number) });
  const gone = await seek(me, key, "gone", "up");
  expect(gone.found).toBe(false);
  expect(gone.reads).toBeLessThanOrEqual(COUNT / 50);
  expect(goesUp(chat(me, key))).toBe(false);
}, 60_000);

it("#5979: a place left far up is reached again from the end, over the gap that was there", async () => {
  const count = 600;
  const { key, ids, address } = await longChat(undefined, count);
  const me = await reader(address, key);
  // As a search result left the chat: read to its start, the reader at the end again.
  await readOn(me, key, "up");
  const { found, reads } = await seek(me, key, ids[200]!, "newest");
  expect(found).toBe(true);
  expect(reads).toBeLessThanOrEqual(count / 50);
}, 60_000);

it("#5979: the search for a message that was removed ends, from the end of the chat and from far up", async () => {
  const { key, ids, address } = await longChat();
  const me = await reader(address, key);
  // Its place by time, as Search has it: below note 100, and between two that are there.
  const { timestamp } = chat(me, key).items[0]!;
  for (const [from, at] of [
    ["the end", timestamp! - 1],
    ["far up", timestamp],
    ["far up", null],
  ] as const) {
    if (from === "far up") await readOn(me, key, "up");
    let way: SeekWay | undefined;
    let reads = 0;
    for (; reads < ENDLESS && !itemOf(chat(me, key), "removed"); reads += 1) {
      const next = searchWay(chat(me, key), at, way);
      if (next === null) break;
      way = next;
      await read(me, key, way);
    }
    expect(reads, from).toBeLessThanOrEqual(COUNT / 50 + 4);
  }
  expect(shown(me, key)).toContain(ids[0]);
}, 60_000);

it("#5979: two windows on one chat, near its top and at the gap from below, don't take pages from each other", async () => {
  const { key, address } = await longChat();
  const me = await reader(address, key);
  // Read up to where both have something to gain: more above the older part, and a gap.
  for (let n = 0; n < 4; n += 1) await read(me, key, "up");
  expect(goesUp(chat(me, key))).toBe(true);
  /** Within five messages: nearer than any page is asked for. */
  const NEAR = 5;
  const windows = [
    { reads: parts(me, key).older[2]!, top: true, moved: true },
    { reads: parts(me, key).newest[2]!, top: false, moved: true },
  ];
  let pages = 0;
  for (let turn = 0; turn < ENDLESS; turn += 1) {
    const window = windows[turn % 2]!;
    const { older, newest } = parts(me, key);
    const at = (window.top ? older : newest).indexOf(window.reads);
    const way = byItself({
      gap: window.top || older.length === 0 ? null : { way: "newest", near: at < NEAR },
      up: window.top && at < NEAR && goesUp(chat(me, key)),
      full: chat(me, key).earlierLimit === true,
      moved: window.moved,
    });
    if (way === null) continue;
    window.moved = false;
    pages += 1;
    await read(me, key, way);
  }
  // Each scrolled once: each has at most its one page.
  expect(pages).toBeLessThanOrEqual(2);
}, 60_000);
