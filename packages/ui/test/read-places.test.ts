// A file reopens at the same place (F-634): the handed-over file open when a
// person left a task, and each file's view and top, kept for this session in
// memory, for the gateway it was kept on, within its bounds.

import { MAX_READ_PLACE_FILES, MAX_READ_PLACE_TASKS, type ChatFile } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ArtifactRequest } from "../src/work/ArtifactReader.tsx";
import { shownLevels, type Level } from "../src/work/FilesTab.tsx";
import {
  handedFileKey,
  keepOpen,
  keepPlace,
  keepPlayed,
  keepRead,
  keepZoom,
  keptOpen,
  keptPlace,
  keptPlayed,
  keptZoom,
  placesOn,
  sameGateway,
  whenEmptied,
  type PlaceGateway,
  type PlaceWhere,
} from "../src/work/read-places.ts";
import { contentStep, scrollToTop, topOf } from "../src/work/useReadPlace.ts";
import { reopenedZoom, ZOOM_MAX, ZOOM_MIN } from "../src/work/pdf-view.ts";
import { clampView, reopenedView, zoomFrame, zoomLimits } from "../src/zoom.ts";
import { endSlack, playedHandlers, reopenedAt } from "../src/work/MediaPlayer.tsx";

const A = { target: 1, gatewayId: "gateway-a" };
const B = { target: 1, gatewayId: "gateway-b" };
const KEY = "agent:otto:disk-space";
const where = (fileKey: string, taskKey = KEY, gateway: PlaceGateway = A): PlaceWhere => ({
  gateway,
  taskKey,
  fileKey,
});
const file: ChatFile = {
  artifactId: "artifact_managed_media_field-log",
  name: "field-log.txt",
  mimeType: "text/plain",
  sizeBytes: 9_000,
  messageId: "m1",
};
const request: ArtifactRequest = {
  taskKey: KEY,
  file,
  sentAt: 1,
  shown: { ...A, connectedAt: 5 },
  rowId: "bot-file-r1",
  openedOn: { ...A, connectedAt: 5 },
  nonce: 4,
};
/** Start each test on a gateway of its own: the memory of the last one is emptied. */
let fresh = 0;
const start = () => placesOn({ target: 1, gatewayId: `fresh-${(fresh += 1)}` }) && placesOn(A);

describe("F-634: a file reopens at the same place", () => {
  it("F-634: leaving a task with a file open and returning opens that file", () => {
    start();
    keepOpen(A, KEY, request);
    // Another task read in between.
    keepOpen(A, "agent:otto:backup", null);
    expect(keptOpen(A, KEY)).toBe(request);
    // Back in the task, the pane holds no request of its own: the kept one's level stands.
    const stack: Level[] = [{ kind: "task" }, { kind: "artifact", request, from: null }];
    expect(shownLevels(stack, null, keptOpen(A, KEY))).toHaveLength(2);
    // Without it, it would not.
    expect(shownLevels(stack, null)).toEqual([{ kind: "task" }]);
  });

  it("F-634: a file closed with Back stays closed", () => {
    start();
    keepOpen(A, KEY, request);
    // Back: the open file is none.
    keepOpen(A, KEY, null);
    expect(keptOpen(A, KEY)).toBeNull();
  });

  it("F-634: a file reopens at the line that was at the top, in a narrower pane too", () => {
    // Lines 20 px high, the pane scrolled to 410 px: line 20 is at the top, half of it above.
    const pane = fakePane(20, 50, 410);
    const top = topOf(pane.body, pane.scroller)!;
    expect(top).toEqual({ at: 20, within: 0.5 });
    // Narrower, the lines wrap to 30 px: the same line is at the top again, as far into it.
    const narrow = fakePane(30, 50, 0);
    scrollToTop(narrow.body, narrow.scroller, top);
    expect(narrow.scroller.scrollTop).toBe(20 * 30 + 15);
    expect(topOf(narrow.body, narrow.scroller)).toEqual(top);
    // At the start nothing is kept: the file opens at its start, as the first time.
    const unscrolled = fakePane(20, 50, 0);
    expect(topOf(unscrolled.body, unscrolled.scroller)).toBeNull();
  });

  it("#3463 F-634: resizing between sheets keeps the space before the next paragraph", () => {
    const pane = fakePane(20, 50, 410, 150);
    const top = topOf(pane.body, pane.scroller)!;
    expect(top).toEqual({ at: 3, within: 0, gap: 40 });
    const narrow = fakePane(15, 50, 0, 120);
    scrollToTop(narrow.body, narrow.scroller, top);
    expect(narrow.scroller.scrollTop).toBe(320);
  });

  it("#3463 #6508: a paragraph starting under the title row keeps its start where it was as the sheet is resized", () => {
    // 48 px are covered. The paragraph starts 40 px down, so 8 px of it are under the row.
    const pane = fakePane(72, 50, 410, 150);
    const top = topOf(pane.body, pane.scroller, undefined, 48)!;
    expect(top).toEqual({ at: 3, within: 0, gap: -8 });
    const narrow = fakePane(54, 50, 0, 120);
    scrollToTop(narrow.body, narrow.scroller, top, undefined, 48);
    expect(narrow.scroller.scrollTop).toBe(320);
    // One cut off by the pane's own edge is still kept by how far into it the row ends.
    pane.scroller.scrollTop = 456;
    expect(topOf(pane.body, pane.scroller, undefined, 48)).toEqual({ at: 3, within: 0.75 });
  });

  it("#3463 F-634: a fast scroll near the end of a long document measures only a few blocks", () => {
    const pane = fakePane(20, 5_000, 99_970);
    expect(topOf(pane.body, pane.scroller)).toEqual({ at: 4_998, within: 0.5 });
    expect(pane.reads()).toBeLessThan(16);
    pane.scroller.scrollTop = 99_980;
    expect(topOf(pane.body, pane.scroller)).toEqual({ at: 4_999, within: 0 });
    pane.scroller.scrollTop = 100_000;
    expect(topOf(pane.body, pane.scroller)).toBeNull();
  });

  it("F-634: Source stays Source: the view is kept with the place, for its content", () => {
    start();
    keepPlace(where("task:notes/inventory.md"), {
      version: "hash-1",
      view: "source",
      top: { at: 60, within: 0 },
    });
    expect(keptPlace(where("task:notes/inventory.md"))).toEqual({
      version: "hash-1",
      view: "source",
      top: { at: 60, within: 0 },
    });
  });

  it("F-634: a changed file opens at its start, also when it changes after it was first read", () => {
    const kept = { version: "hash-1", view: "source", top: { at: 60, within: 0 } };
    // The first read: the kept place for this very content, or the start for other content.
    expect(contentStep(kept, null, "hash-1")).toBe("restore");
    expect(contentStep(kept, null, "hash-2")).toBe("start");
    expect(contentStep(null, null, "hash-1")).toBe("same");
    // A later read: the same content stays where the person is; other content starts again,
    // whatever was kept (it changed in view, or behind another tab of the pane).
    expect(contentStep(kept, "hash-1", "hash-1")).toBe("same");
    expect(contentStep(kept, "hash-1", "hash-2")).toBe("start");
    expect(contentStep(null, "hash-1", "hash-2")).toBe("start");
  });

  it("F-634: two gateways with the same task key: nothing of one is read or kept under the other, even before its identity is known", () => {
    start();
    let emptied = 0;
    whenEmptied(() => (emptied += 1));
    keepPlace(where("task:notes/inventory.md"), { version: "h", view: "source", top: null });
    keepOpen(A, KEY, request);
    // The host pointed at another gateway: its identity isn't known yet, and it is emptied already.
    const next = { target: 2, gatewayId: null };
    expect(placesOn(next)).toBe(false);
    expect(emptied).toBe(1);
    expect(keptOpen(next, KEY)).toBeNull();
    // Its identity arrives: nothing of the first is there.
    const known = { target: 2, gatewayId: "gateway-a" };
    expect(placesOn(known)).toBe(true);
    expect(keptOpen(known, KEY)).toBeNull();
    expect(keptPlace(where("task:notes/inventory.md", KEY, known))).toBeNull();
    // A reconnect to it, identity not yet read again: the same gateway, nothing emptied or read.
    expect(placesOn({ target: 2, gatewayId: null })).toBe(false);
    expect(emptied).toBe(1);
    expect(sameGateway(known, { target: 2, gatewayId: null })).toBe(true);
    expect(sameGateway(known, { target: 2, gatewayId: "gateway-b" })).toBe(false);
    expect(sameGateway(known, { target: 3, gatewayId: "gateway-a" })).toBe(false);
  });

  it("F-634: another gateway sees none of it, and it is emptied on the change", () => {
    start();
    let emptied = 0;
    whenEmptied(() => (emptied += 1));
    keepOpen(A, KEY, request);
    keepPlace(where("task:notes/inventory.md"), { version: "h", view: "source", top: null });
    // The same task key on another gateway: nothing.
    expect(keptOpen(B, KEY)).toBeNull();
    expect(keptPlace(where("task:notes/inventory.md", KEY, B))).toBeNull();
    expect(emptied).toBe(1);
    // The first gateway back: it was emptied, not hidden.
    expect(keptOpen(A, KEY)).toBeNull();
    expect(keptPlace(where("task:notes/inventory.md"))).toBeNull();
    // While the gateway's identity isn't known, nothing is read or kept.
    keepPlace(where("x", KEY, { target: 1, gatewayId: null }), {
      version: "h",
      view: null,
      top: null,
    });
    expect(keptPlace(where("x", KEY, { target: 1, gatewayId: null }))).toBeNull();
    expect(keptPlace(where("x", KEY, A))).toBeNull();
  });

  it("F-634: the 51st task and the 21st file push out the least recently read", () => {
    start();
    expect(MAX_READ_PLACE_TASKS).toBe(50);
    expect(MAX_READ_PLACE_FILES).toBe(20);
    const place = { version: "h", view: null, top: { at: 1, within: 0 } };
    for (let i = 0; i < MAX_READ_PLACE_TASKS; i += 1) keepPlace(where("f", `task-${i}`), place);
    // Task 0 read again: task 1 is now the least recently read.
    expect(keptPlace(where("f", "task-0"))).toEqual(place);
    keepPlace(where("f", "task-50"), place);
    expect(keptPlace(where("f", "task-1"))).toBeNull();
    expect(keptPlace(where("f", "task-0"))).toEqual(place);
    expect(keptPlace(where("f", "task-50"))).toEqual(place);
    for (let i = 0; i < MAX_READ_PLACE_FILES; i += 1) keepPlace(where(`file-${i}`), place);
    expect(keptPlace(where("file-0"))).toEqual(place);
    keepPlace(where("file-20"), place);
    expect(keptPlace(where("file-1"))).toBeNull();
    expect(keptPlace(where("file-0"))).toEqual(place);
  });

  it("F-634: a workspace file and a handed-over file are kept alike, by one reader hook", () => {
    start();
    const place = { version: "9000", view: "source", top: { at: 300, within: 0 } };
    keepPlace(where(handedFileKey(file)), place);
    keepPlace(where("workspace:otto:notes/inventory.md"), { ...place, version: "hash" });
    expect(keptPlace(where(handedFileKey(file)))).toEqual(place);
    expect(keptPlace(where("workspace:otto:notes/inventory.md"))?.top).toEqual(place.top);
    // Both readers take their view and place from the same hook.
    for (const reader of ["Reader.tsx", "ArtifactReader.tsx"])
      expect(readFileSync(new URL(`../src/work/${reader}`, import.meta.url), "utf8")).toMatch(
        /useReadPlace(<[^>]*>)?\(/,
      );
  });

  it("F-634: nothing is written to stored preferences or sent to the gateway", () => {
    for (const name of ["read-places.ts", "useReadPlace.ts"]) {
      // The code, its comments left out.
      const source = readFileSync(new URL(`../src/work/${name}`, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(source).not.toMatch(
        /localStorage|sessionStorage|indexedDB|preferences|writePreference/,
      );
      expect(source).not.toMatch(/\.invoke\(|\.send\(|useCommand/);
    }
  });
});

describe("F-634: a file reopens at the zoom it was read at", () => {
  const pdf = where("artifact:row-8:guide");
  const shot = where("artifact:row-9:shot");
  const read = (at: PlaceWhere, version: string) =>
    keepPlace(at, { version, view: "preview", top: null });

  it("F-634: a PDF read at 150% reopens at 150%", () => {
    start();
    read(pdf, "v1");
    expect(reopenedZoom(keptZoom(pdf, "v1"))).toBe("fit");
    keepZoom(pdf, "v1", { kind: "pdf", zoom: 1.5 });
    expect(reopenedZoom(keptZoom(pdf, "v1"))).toBe(1.5);
  });

  it("F-634: a PDF read at Fit reopens at Fit, the choice and not the share it drew at", () => {
    start();
    read(pdf, "v1");
    keepZoom(pdf, "v1", { kind: "pdf", zoom: 1.5 });
    keepZoom(pdf, "v1", { kind: "pdf", zoom: "fit" });
    expect(keptZoom(pdf, "v1")).toEqual({ kind: "pdf", zoom: "fit" });
    expect(reopenedZoom(keptZoom(pdf, "v1"))).toBe("fit");
  });

  it("F-634: the pane's picture reopens at the view it was read at; at fit, at fit", () => {
    start();
    read(shot, "p1");
    const view = { scale: 1, x: -640, y: -210 };
    keepZoom(shot, "p1", { kind: "picture", view });
    const kept = keptZoom(shot, "p1");
    expect(kept?.kind === "picture" && reopenedView(kept.view)).toEqual(view);
    keepZoom(shot, "p1", { kind: "picture", view: null });
    const fit = keptZoom(shot, "p1");
    expect(fit?.kind === "picture" && reopenedView(fit.view)).toBeNull();
    // A PDF's zoom is not a picture's view, nor the other way round.
    expect(reopenedZoom(keptZoom(shot, "p1"))).toBe("fit");
  });

  it("F-634: a file whose bytes changed opens fresh, at fit", () => {
    start();
    read(pdf, "v1");
    keepZoom(pdf, "v1", { kind: "pdf", zoom: 2 });
    expect(keptZoom(pdf, "v2")).toBeNull();
    // Nothing is kept for content the place was not kept for.
    keepZoom(pdf, "v2", { kind: "pdf", zoom: 3 });
    expect(keptZoom(pdf, "v1")).toEqual({ kind: "pdf", zoom: 2 });
    // The reader keeping its own place keeps the zoom, for the same content only.
    keepRead(pdf, { version: "v1", view: "preview", top: { at: 4, within: 0 } });
    expect(keptZoom(pdf, "v1")).toEqual({ kind: "pdf", zoom: 2 });
    keepRead(pdf, { version: "v2", view: "preview", top: null });
    expect(keptZoom(pdf, "v2")).toBeNull();
  });

  it("F-634: the zoom is the task's and the gateway's it was read in", () => {
    start();
    read(pdf, "v1");
    keepZoom(pdf, "v1", { kind: "pdf", zoom: 2 });
    expect(keptZoom(where(pdf.fileKey, "agent:otto:backup"), "v1")).toBeNull();
    // On another gateway none of it is read, and the memory is emptied on the change.
    expect(keptZoom(where(pdf.fileKey, KEY, B), "v1")).toBeNull();
    expect(keptZoom(pdf, "v1")).toBeNull();
  });

  it("F-634: a zoom past the rules now is clamped as a typed or pinched one is", () => {
    // A PDF: from 50% to 400%; anything that is not a share opens at Fit.
    expect(reopenedZoom({ kind: "pdf", zoom: 9 })).toBe(ZOOM_MAX);
    expect(reopenedZoom({ kind: "pdf", zoom: 0.1 })).toBe(ZOOM_MIN);
    expect(reopenedZoom({ kind: "pdf", zoom: Number.NaN })).toBe("fit");
    // A picture's view read at 50% in a narrow pane, reopened in a wider one whose fit is past
    // it: at fit, never smaller.
    const picture = { width: 1600, height: 1000 };
    const kept = reopenedView({ scale: 0.5, x: -200, y: -50 })!;
    const frame = zoomFrame(picture, { width: 1000, height: 0 }, true);
    const limits = zoomLimits(picture, frame, true);
    expect(limits.fit).toBe(0.625);
    expect(clampView(kept, picture, frame, limits)).toEqual({ scale: limits.fit, x: 0, y: 0 });
    // Not a view: fit.
    expect(reopenedView({ scale: 0, x: 0, y: 0 })).toBeNull();
    expect(reopenedView({ scale: 2, x: Number.POSITIVE_INFINITY, y: 0 })).toBeNull();
  });
});

describe("F-634: a recording reopens where it was paused", () => {
  const voice = where("artifact:row-9:voice-note");
  const read = (at: PlaceWhere, version: string) =>
    keepPlace(at, { version, view: null, top: null });

  it("F-634: paused at 12:40, it reopens at 12:40", () => {
    start();
    read(voice, "r1");
    expect(reopenedAt(keptPlayed(voice, "r1"), 1_200)).toBe(0);
    keepPlayed(voice, "r1", 760);
    expect(reopenedAt(keptPlayed(voice, "r1"), 1_200)).toBe(760);
  });

  it("F-634: played to its end, or within its last few seconds, it opens from the start", () => {
    expect(reopenedAt(1_200, 1_200)).toBe(0);
    expect(reopenedAt(1_198, 1_200)).toBe(0);
    expect(reopenedAt(1_196, 1_200)).toBe(1_196);
    // A short one's end is its last tenth: a second and a half has 0.15 s of end.
    expect(endSlack(1.5)).toBeCloseTo(0.15);
    expect(reopenedAt(1.4, 1.5)).toBe(0);
    expect(reopenedAt(1.3, 1.5)).toBe(1.3);
  });

  it("F-634: a position past its length, or that is not one, is ignored", () => {
    expect(reopenedAt(1_300, 1_200)).toBe(0);
    expect(reopenedAt(Number.NaN, 1_200)).toBe(0);
    expect(reopenedAt(-5, 1_200)).toBe(0);
    // Its length unknown, no position can be held to it.
    expect(reopenedAt(30, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("F-634: a recording whose bytes changed opens from the start", () => {
    start();
    read(voice, "r1");
    keepPlayed(voice, "r1", 760);
    expect(keptPlayed(voice, "r2")).toBeNull();
    keepPlayed(voice, "r2", 30);
    expect(keptPlayed(voice, "r1")).toBe(760);
    // The reader keeping its own place keeps the position, for the same content only.
    keepRead(voice, { version: "r1", view: null, top: null });
    expect(keptPlayed(voice, "r1")).toBe(760);
    keepRead(voice, { version: "r2", view: null, top: null });
    expect(keptPlayed(voice, "r2")).toBeNull();
  });

  it("F-634: the position is the task's and the gateway's it was played in", () => {
    start();
    read(voice, "r1");
    keepPlayed(voice, "r1", 760);
    expect(keptPlayed(where(voice.fileKey, "agent:otto:backup"), "r1")).toBeNull();
    expect(keptPlayed(where(voice.fileKey, KEY, B), "r1")).toBeNull();
    expect(keptPlayed(voice, "r1")).toBeNull();
  });

  it("F-634: it is written when it pauses or ends, never while it plays", () => {
    const kept: number[] = [];
    const handlers = playedHandlers((seconds) => kept.push(seconds));
    // Only these: no time update, play or seek writes anything.
    expect(Object.keys(handlers).sort()).toEqual(["onEnded", "onPause"]);
    handlers.onPause({ currentTarget: { currentTime: 760 } } as never);
    handlers.onEnded();
    expect(kept).toEqual([760, 0]);
  });
});

/** A pane of `count` lines `height` px high, from the scroller's top, scrolled to `scrollTop`. */
function fakePane(height: number, count: number, scrollTop: number, step = height) {
  let reads = 0;
  const scroller = { scrollTop, getBoundingClientRect: () => ({ top: 0 }) };
  const lines = Array.from({ length: count }, (_, at) => ({
    getBoundingClientRect: () => {
      reads += 1;
      const top = at * step - scroller.scrollTop;
      return { top, bottom: top + height, height };
    },
  }));
  const body = { querySelectorAll: () => lines };
  return {
    body: body as unknown as HTMLElement,
    scroller: scroller as unknown as HTMLElement,
    reads: () => reads,
  };
}
