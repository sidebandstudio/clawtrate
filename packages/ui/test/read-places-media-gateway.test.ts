// A recording's close that comes once the pane is on another gateway (#1623, F-634): the
// player keeps where it was as it closes, for the gateway it was opened on. Under another
// gateway that close keeps nothing and empties nothing, so what was read there since stays.
// Each place here is the one `ArtifactReader` gives its player, written through the player's
// own pause handler or as its close writes; each test sets the order of the close and the reads.

import { describe, expect, it } from "vitest";
import { playedHandlers, type MediaPlace } from "../src/work/MediaPlayer.tsx";
import {
  keepPlace,
  keepRead,
  keepPlayed,
  keptPlace,
  keptPlayed,
  placesOn,
  whenEmptied,
  type PlaceGateway,
  type PlaceWhere,
} from "../src/work/read-places.ts";

const KEY = "agent:otto:disk-space";
const VOICE = "artifact:m1:artifact_managed_media_voice-note";
const NOTES = "task:notes/inventory.md";
const A = { target: 1, gatewayId: "gateway-a" };
const where = (gateway: PlaceGateway, fileKey = VOICE): PlaceWhere => ({
  gateway,
  taskKey: KEY,
  fileKey,
});

/** The place `ArtifactReader` gives its player for a recording of this content. */
const mediaPlace = (at: PlaceWhere, version: string): MediaPlace => ({
  at: keptPlayed(at, version),
  onPlayed: (seconds) => keepPlayed(at, version, seconds),
});

/** The recording opened on `gateway`: the pane on it, the reader's own place kept, its player's place. */
function opened(gateway: PlaceGateway, version = "r1"): MediaPlace {
  placesOn(gateway);
  keepRead(where(gateway), { version, view: null, top: null });
  return mediaPlace(where(gateway), version);
}

/** A pause, as the player's own handler takes it. */
const pause = (place: MediaPlace, currentTime: number) =>
  playedHandlers(place.onPlayed).onPause({ currentTarget: { currentTime } } as never);

/** Start each test on a gateway of its own: the memory of the last one is emptied. */
let fresh = 0;
const start = () => placesOn({ target: 0, gatewayId: `fresh-${(fresh += 1)}` });

describe("F-634: a recording closed after the pane moved to another gateway", () => {
  // Another gateway at another address, the same address with another identity, and another
  // address under the same name: each is another gateway.
  for (const [kind, B] of [
    ["at another address", { target: 2, gatewayId: "gateway-b" }],
    ["at the same address with another identity", { target: 1, gatewayId: "gateway-b" }],
    ["at another address under the same name", { target: 2, gatewayId: "gateway-a" }],
  ] as const) {
    it(`F-634: a close on A after the pane moved to a gateway ${kind} leaves that gateway's places`, () => {
      start();
      let emptied = 0;
      whenEmptied(() => (emptied += 1));
      const onA = opened(A);
      // The pane moves to B: the memory is emptied for it. There, B's recording is paused at
      // 5:00 and a note is read down to its 60th line.
      const onB = opened(B);
      expect(emptied).toBe(2);
      pause(onB, 300);
      keepPlace(where(B, NOTES), { version: "h1", view: "source", top: { at: 60, within: 0 } });
      // Only now does A's player close, at 12:40, as it was playing.
      onA.onPlayed(760);
      // B's recording reopens at 5:00 and its note at the 60th line: nothing was emptied again.
      expect(mediaPlace(where(B), "r1").at).toBe(300);
      expect(keptPlace(where(B, NOTES))?.top).toEqual({ at: 60, within: 0 });
      expect(emptied).toBe(2);
      // Nor was A's place kept for when the pane is back on A: it was emptied, not hidden.
      expect(placesOn(A)).toBe(true);
      expect(keptPlayed(where(A), "r1")).toBeNull();
    });
  }

  it("F-634: on the gateway it was opened on, a close keeps where it was, for its content only", () => {
    start();
    const onA = opened(A);
    onA.onPlayed(760);
    expect(mediaPlace(where(A), "r1").at).toBe(760);
    pause(onA, 790);
    expect(mediaPlace(where(A), "r1").at).toBe(790);
    // The file's bytes changed since it opened: the old content's close writes over nothing.
    keepRead(where(A), { version: "r2", view: null, top: null });
    onA.onPlayed(800);
    expect(keptPlayed(where(A), "r2")).toBeNull();
    expect(keptPlayed(where(A), "r1")).toBeNull();
  });

  it("F-634: a close while the gateway's identity is read again is kept, and shows only on that gateway", () => {
    start();
    let emptied = 0;
    whenEmptied(() => (emptied += 1));
    const onA = opened(A);
    // A reconnect: the same address, its identity not known yet. Nothing is emptied or read.
    expect(placesOn({ target: 1, gatewayId: null })).toBe(false);
    onA.onPlayed(760);
    expect(emptied).toBe(1);
    // The same gateway again: the recording reopens where it closed.
    expect(placesOn(A)).toBe(true);
    expect(mediaPlace(where(A), "r1").at).toBe(760);
    // Another gateway at that address instead: none of it.
    const other = { target: 1, gatewayId: "gateway-b" };
    expect(placesOn(other)).toBe(true);
    expect(emptied).toBe(2);
    expect(keptPlayed(where(other), "r1")).toBeNull();
  });
});
