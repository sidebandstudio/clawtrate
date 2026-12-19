// The sidebar's width (#792): its limits, where a drag let go rests, the edge held under the
// pointer, the keyboard's moves, the fit to the window, and what this device keeps.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { edgeTimeAt } from "../src/rail-fold.ts";
import {
  RAIL_DEFAULT,
  RAIL_DEFAULT_COMPACT,
  RAIL_NARROWEST,
  RAIL_PICTURES,
  RAIL_WIDEST,
  isFoldKey,
  railDefault,
  railDragStep,
  railFoldToggled,
  railLetGo,
  railLetGoFlips,
  railWidthAfterKey,
  railWidthAt,
  railWidthDragged,
  railWidthShown,
  railWidthWords,
  readRailUnfolded,
  readRailWidth,
  writeRailUnfolded,
  writeRailWidth,
} from "../src/rail-width.ts";

describe("the sidebar's width", () => {
  it("#792: is the rail of pictures, or a width with names between the narrowest and the widest, and nothing between the two", () => {
    expect([RAIL_PICTURES, RAIL_NARROWEST, RAIL_DEFAULT, RAIL_WIDEST]).toEqual([72, 208, 280, 400]);
    expect(railWidthAt(0)).toBe(72);
    expect(railWidthAt(-50)).toBe(72);
    expect(railWidthAt(Number.NaN)).toBe(72);
    // Under halfway between the rail and the narrowest width with names: the rail.
    expect(railWidthAt(139)).toBe(72);
    expect(railWidthAt(140)).toBe(208);
    expect(railWidthAt(190)).toBe(208);
    expect(railWidthAt(208)).toBe(208);
    expect(railWidthAt(311.6)).toBe(312);
    expect(railWidthAt(400)).toBe(400);
    expect(railWidthAt(900)).toBe(400);
  });

  it("#792: leaves the conversation its 440 px, and the rail always fits", () => {
    expect(railWidthShown(400, 1440)).toBe(400);
    expect(railWidthShown(400, 800)).toBe(360);
    expect(railWidthShown(300, 688)).toBe(248);
    expect(railWidthShown(RAIL_PICTURES, 688)).toBe(72);
    expect(railWidthShown(280, null)).toBe(280);
  });

  it("#1410: in a window whose width isn't a whole number of pixels, is still a whole number", () => {
    expect(railWidthShown(400, 800.796875)).toBe(360);
    expect(railWidthShown(400, 800.5)).toBe(360);
    expect(railWidthShown(352, 800.5)).toBe(352);
    expect(railWidthShown(400, 1440.5)).toBe(400);
    expect(railWidthShown(300, 690.4)).toBe(250);
    expect(railWidthShown(RAIL_PICTURES, 700.5)).toBe(72);
  });

  it("#792: defaults to 280 px, and to 248 px in a window under 900 px", () => {
    expect(railDefault(1440)).toBe(RAIL_DEFAULT);
    expect(railDefault(900)).toBe(RAIL_DEFAULT);
    expect(railDefault(899)).toBe(RAIL_DEFAULT_COMPACT);
    expect(railDefault(null)).toBe(RAIL_DEFAULT);
  });

  it("#792: arrows move it 8 px (32 with Shift) and step over the gap; Home and End go to the limits", () => {
    expect(railWidthAfterKey(280, "ArrowLeft", false)).toBe(272);
    expect(railWidthAfterKey(280, "ArrowRight", false)).toBe(288);
    expect(railWidthAfterKey(280, "ArrowLeft", true)).toBe(248);
    expect(railWidthAfterKey(212, "ArrowLeft", false)).toBe(208);
    expect(railWidthAfterKey(208, "ArrowLeft", false)).toBe(72);
    expect(railWidthAfterKey(72, "ArrowLeft", false)).toBe(72);
    expect(railWidthAfterKey(72, "ArrowRight", false)).toBe(208);
    expect(railWidthAfterKey(396, "ArrowRight", false)).toBe(400);
    expect(railWidthAfterKey(280, "Home", false)).toBe(72);
    expect(railWidthAfterKey(280, "End", false)).toBe(400);
    expect(railWidthAfterKey(280, "ArrowUp", false)).toBeNull();
    expect(railWidthAfterKey(280, "a", false)).toBeNull();
  });

  it("#792: is announced in words", () => {
    expect(railWidthWords(72)).toBe("Pictures only");
    expect(railWidthWords(280)).toBe("280 pixels");
  });
});

describe("the sidebar's edge dragged, with motion", () => {
  const fold = { from: 280, to: RAIL_PICTURES, folding: true };
  const unfold = { from: RAIL_PICTURES, to: RAIL_NARROWEST, folding: false };

  it("#3332: is drawn under the pointer at every pixel from the rail to the widest, with no snap", () => {
    expect([139, 140, 207, 208, 400].map(railWidthDragged)).toEqual([139, 140, 207, 208, 400]);
    expect(railWidthDragged(100.4)).toBe(100);
    expect(railWidthDragged(20)).toBe(72);
    expect(railWidthDragged(900)).toBe(400);
    expect(railWidthDragged(Number.NaN)).toBe(72);
  });

  it("#3332: let go, rests in the rail under 140 px, at 208 px up to 208, and where it is above", () => {
    expect([139, 140, 207, 208, 400].map(railWidthAt)).toEqual([72, 208, 208, 208, 400]);
  });

  it("#3332: from a width with names: follows the pointer down to 208 px, and under it holds the fold from where it is drawn", () => {
    expect(railDragStep(400, null, 280)).toEqual({ kind: "lay", width: 400 });
    expect(railDragStep(208, null, 280)).toEqual({ kind: "lay", width: 208 });
    expect(railDragStep(207, null, 280)).toEqual({ kind: "begin", toward: 72 });
    // Held, under the pointer all the way to the rail, and past it.
    for (const edge of [207, 140, 139, 72, 72])
      expect(railDragStep(edge, fold, 72)).toEqual({ kind: "seek" });
    // Back above where the fold began, a width with names again.
    expect(railDragStep(300, fold, 72)).toEqual({ kind: "lay", width: 300 });
    // Begun at 208: back at 208 the fold is undone, and the width follows.
    expect(railDragStep(208, { ...fold, from: 208 }, 72)).toEqual({ kind: "seek" });
    expect(railDragStep(209, { ...fold, from: 208 }, 72)).toEqual({ kind: "lay", width: 209 });
  });

  it("#3332: from the rail outward: holds the unfold from 72 px to 208 px, then follows the pointer", () => {
    expect(railDragStep(72, null, 72)).toEqual({ kind: "lay", width: 72 });
    expect(railDragStep(73, null, 72)).toEqual({ kind: "begin", toward: 208 });
    for (const edge of [73, 139, 140, 207, 208])
      expect(railDragStep(edge, unfold, 208)).toEqual({ kind: "seek" });
    expect(railDragStep(209, unfold, 208)).toEqual({ kind: "lay", width: 209 });
    expect(railDragStep(400, unfold, 208)).toEqual({ kind: "lay", width: 400 });
    // Straight out past 208 in one step: the width, as the pointer has it.
    expect(railDragStep(300, null, 72)).toEqual({ kind: "lay", width: 300 });
  });

  it("#3332: a move picked up mid-way turns round when the pointer goes back past where it began", () => {
    // Settling back to 208 from 170, taken in hand and dragged on toward the rail: a fold from there.
    const settling = { from: 170, to: RAIL_NARROWEST, folding: false };
    expect(railDragStep(180, settling, 208)).toEqual({ kind: "seek" });
    expect(railDragStep(160, settling, 208)).toEqual({ kind: "begin", toward: 72 });
    // Folding from 170, dragged back out: an unfold from there; above 208, a width with names.
    const folding = { from: 170, to: RAIL_PICTURES, folding: true };
    expect(railDragStep(100, folding, 72)).toEqual({ kind: "seek" });
    expect(railDragStep(180, folding, 72)).toEqual({ kind: "begin", toward: 208 });
    expect(railDragStep(250, folding, 72)).toEqual({ kind: "lay", width: 250 });
  });

  it("#3332: let go folding: under 140 px it plays on to the rail; at 140 px and above it turns round to 208, or to where it is above that", () => {
    const go = (edge: number) => railLetGo(edge, fold, RAIL_PICTURES, false);
    expect(go(139)).toEqual({ width: 72, then: "release" });
    expect(go(72)).toEqual({ width: 72, then: "release" });
    expect(go(140)).toEqual({ width: 208, then: "turn" });
    expect(go(207)).toEqual({ width: 208, then: "turn" });
    expect(go(208)).toEqual({ width: 208, then: "turn" });
    expect(go(250)).toEqual({ width: 250, then: "turn" });
  });

  it("#3332: let go unfolding from the rail: at 140 px and above it plays on to 208; under it turns round to the rail", () => {
    const go = (edge: number) => railLetGo(edge, unfold, RAIL_NARROWEST, false);
    expect(go(140)).toEqual({ width: 208, then: "release" });
    expect(go(207)).toEqual({ width: 208, then: "release" });
    expect(go(208)).toEqual({ width: 208, then: "release" });
    expect(go(139)).toEqual({ width: 72, then: "turn" });
    expect(go(73)).toEqual({ width: 72, then: "turn" });
  });

  it("#3332: a button's unfold taken in hand: the release decides, so let go between 140 and 208 px it lands at 208", () => {
    const toKept = { from: RAIL_PICTURES, to: 280, folding: false };
    const go = (edge: number) => railLetGo(edge, toKept, 280, false);
    // Turned to 208 from where it is drawn: a width with names to another is still a turn.
    expect(go(170)).toEqual({ width: 208, then: "turn" });
    expect(go(140)).toEqual({ width: 208, then: "turn" });
    expect(go(139)).toEqual({ width: 72, then: "turn" });
    expect(go(250)).toEqual({ width: 250, then: "turn" });
    expect(go(280)).toEqual({ width: 280, then: "release" });
  });

  it("#3332: the pointer decides even when the move has ended under it: a resize mid-hold still lands where the pointer says", () => {
    // Held at 170 over a rail laid out as pictures, the move gone: it turns to 208 from there.
    expect(railLetGo(170, null, RAIL_PICTURES, false)).toEqual({ width: 208, then: "turn" });
    expect(railLetGo(100, null, RAIL_PICTURES, false)).toEqual({ width: 72, then: "keep" });
    expect(railLetGo(100, null, 280, false)).toEqual({ width: 72, then: "turn" });
    expect(railLetGo(300, null, 300, false)).toEqual({ width: 300, then: "keep" });
  });

  it("#3332: with motion turned off mid-hold, it goes where the pointer says at once", () => {
    expect(railLetGo(170, fold, RAIL_PICTURES, true)).toEqual({ width: 208, then: "lay" });
    expect(railLetGo(100, fold, RAIL_PICTURES, true)).toEqual({ width: 72, then: "keep" });
    expect(railLetGo(100, unfold, RAIL_NARROWEST, true)).toEqual({ width: 72, then: "lay" });
    expect(railLetGo(170, null, RAIL_NARROWEST, true)).toEqual({ width: 208, then: "keep" });
  });

  it("#3332: is felt as a step where letting go turns, at 140 px, either way, and nowhere else", () => {
    expect(railLetGoFlips(139, 140)).toBe(true);
    expect(railLetGoFlips(140, 139)).toBe(true);
    expect(railLetGoFlips(100, 300)).toBe(true);
    // Not where the fold begins, at 208, nor anywhere else on either side.
    expect(railLetGoFlips(207, 209)).toBe(false);
    expect(railLetGoFlips(141, 400)).toBe(false);
    expect(railLetGoFlips(72, 139)).toBe(false);
  });

  it("#3332: the edge's place is found on the fold's own curve: at its ends, and as far through as the curve has come", () => {
    expect(edgeTimeAt(0)).toBeCloseTo(0, 5);
    expect(edgeTimeAt(1)).toBeCloseTo(1, 5);
    expect(edgeTimeAt(-1)).toBeCloseTo(0, 5);
    expect(edgeTimeAt(2)).toBeCloseTo(1, 5);
    // cubic-bezier(.32,.74,.2,1) at s = 0.5: x = 0.32, y = 0.7775.
    expect(edgeTimeAt(0.7775)).toBeCloseTo(0.32, 4);
    // It eases out: the edge comes most of its way early.
    expect(edgeTimeAt(0.5)).toBeLessThan(0.5);
  });
});

describe("⌘B folds the sidebar", () => {
  it("F-626: folds any width to the rail of pictures, and brings back the width kept before", () => {
    expect(railFoldToggled(312, 312, null)).toEqual({ kept: RAIL_PICTURES, before: 312 });
    expect(railFoldToggled(RAIL_PICTURES, RAIL_PICTURES, 312)).toEqual({ kept: 312, before: null });
    // The default width is kept as none, before and after.
    expect(railFoldToggled(280, null, null)).toEqual({ kept: RAIL_PICTURES, before: null });
    expect(railFoldToggled(RAIL_PICTURES, RAIL_PICTURES, null)).toEqual({
      kept: null,
      before: null,
    });
    // A kept width the window fits narrower comes back as kept, to fit again.
    expect(railFoldToggled(360, 400, null)).toEqual({ kept: RAIL_PICTURES, before: 400 });
  });

  it("F-626: is ⌘B on a Mac and Ctrl+B elsewhere, with no other key held", () => {
    const key = (over: Partial<KeyboardEvent>) => ({
      key: "b",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      ...over,
    });
    expect(isFoldKey(key({ metaKey: true }), true)).toBe(true);
    expect(isFoldKey(key({ metaKey: true, key: "B" }), true)).toBe(true);
    expect(isFoldKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(isFoldKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isFoldKey(key({ metaKey: true }), false)).toBe(false);
    expect(isFoldKey(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isFoldKey(key({ metaKey: true, altKey: true }), true)).toBe(false);
    expect(isFoldKey(key({ metaKey: true, key: "n" }), true)).toBe(false);
    expect(isFoldKey(key({}), true)).toBe(false);
  });
});

describe("the width this device keeps", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    globalThis.localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    } as Storage;
  });
  afterEach(() => {
    // @ts-expect-error -- the test's own stand-in, removed again
    delete globalThis.localStorage;
  });

  it("#792: is kept, read back, and forgotten for the default", () => {
    expect(readRailWidth()).toBeNull();
    writeRailWidth(312);
    expect(store.get("clawtrate.railWidth")).toBe("312");
    expect(readRailWidth()).toBe(312);
    writeRailWidth(RAIL_PICTURES);
    expect(readRailWidth()).toBe(72);
    writeRailWidth(null);
    expect(store.has("clawtrate.railWidth")).toBe(false);
    expect(readRailWidth()).toBeNull();
  });

  it("F-626: the width before ⌘B folded is kept beside the width, and only a width with names", () => {
    expect(readRailUnfolded()).toBeNull();
    writeRailUnfolded(312);
    expect(store.get("clawtrate.railWidthUnfolded")).toBe("312");
    expect(readRailUnfolded()).toBe(312);
    for (const bad of ["72", "100", "401", "abc", ""]) {
      store.set("clawtrate.railWidthUnfolded", bad);
      expect(readRailUnfolded(), bad).toBeNull();
    }
    writeRailUnfolded(null);
    expect(store.has("clawtrate.railWidthUnfolded")).toBe(false);
  });

  it("#1410: the widest width in a window of fractional width is kept and read back", () => {
    writeRailWidth(railWidthShown(RAIL_WIDEST, 800.796875));
    expect(readRailWidth()).toBe(360);
  });

  it("#792: a kept value that isn't a width the sidebar takes is ignored", () => {
    for (const bad of ["", "abc", "100", "150", "401", "9999", "280px", "-1", "12.5"]) {
      store.set("clawtrate.railWidth", bad);
      expect(readRailWidth(), bad).toBeNull();
    }
  });

  it("#792: storage that throws leaves the default", () => {
    globalThis.localStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    expect(readRailWidth()).toBeNull();
    expect(() => writeRailWidth(300)).not.toThrow();
  });
});
