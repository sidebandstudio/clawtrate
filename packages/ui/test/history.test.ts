// Back and forward through the places opened in this window (F-625).

import { describe, expect, it } from "vitest";
import {
  emptyVisits,
  HISTORY_LIMIT,
  historyKeyStep,
  localBackKey,
  onGateway,
  stepped,
  SWIPE_GAP_MS,
  swipeStep,
  visited,
  type Place,
  type Swipe,
  type Visits,
} from "../src/history.ts";

const A = { target: 1, gatewayId: "gateway-a" };
const place = (botId: string, key = `agent:${botId}:main`): Place => ({ botId, key });
const through = (...places: Place[]) =>
  places.reduce((visits, each) => visited(visits, each), emptyVisits(A));
const all = () => true;

describe("the places a person has been", () => {
  it("F-625: are kept newest last, at most 50, and opening the place shown adds nothing", () => {
    const visits = through(place("otto"), place("pip"), place("pip"));
    expect(visits.places).toEqual([place("otto"), place("pip")]);
    expect(visits.at).toBe(1);
    let many: Visits = emptyVisits(A);
    for (let i = 0; i < HISTORY_LIMIT + 10; i += 1) many = visited(many, place(`bot${i}`));
    expect(HISTORY_LIMIT).toBe(50);
    expect(many.places).toHaveLength(50);
    expect(many.places[0]).toEqual(place("bot10"));
    expect(many.at).toBe(49);
  });

  it("F-625: back and forward go through them; going somewhere new after going back drops what was ahead", () => {
    const visits = through(place("otto"), place("pip"), place("marlow"));
    const back = stepped(visits, -1, all)!;
    expect(back.place).toEqual(place("pip"));
    const again = stepped(back.visits, -1, all)!;
    expect(again.place).toEqual(place("otto"));
    expect(stepped(again.visits, -1, all)).toBeNull();
    const forward = stepped(again.visits, 1, all)!;
    expect(forward.place).toEqual(place("pip"));
    // Back on Pip, the place shown is the one stepped to: nothing new is kept.
    expect(visited(forward.visits, place("pip"))).toBe(forward.visits);
    const elsewhere = visited(forward.visits, place("juniper"));
    expect(elsewhere.places).toEqual([place("otto"), place("pip"), place("juniper")]);
    expect(stepped(elsewhere, 1, all)).toBeNull();
  });

  it("F-625: a place that is gone is skipped", () => {
    const task = place("pip", "agent:pip:dashboard:1");
    const visits = through(place("otto"), task, place("gone"), place("marlow"));
    const exists = (each: Place) => each.botId !== "gone" && each.key !== task.key;
    expect(stepped(visits, -1, exists)?.place).toEqual(place("otto"));
    expect(stepped({ ...visits, at: 0 }, 1, exists)?.place).toEqual(place("marlow"));
    expect(stepped(through(place("gone"), place("otto")), -1, exists)).toBeNull();
  });

  it("F-625: belong to the gateway they were made on, and are emptied on another", () => {
    const visits = through(place("otto"), place("pip"));
    expect(onGateway(visits, A)).toBe(visits);
    // Another gateway, also by the host's target: nothing of the first is kept.
    expect(onGateway(visits, { target: 1, gatewayId: "gateway-b" })).toEqual(
      emptyVisits({ target: 1, gatewayId: "gateway-b" }),
    );
    expect(onGateway(visits, { target: 2, gatewayId: "gateway-a" }).places).toEqual([]);
    // Made before the gateway's identity was known, then known: the same gateway.
    const early = through(place("otto"));
    const unnamed = { ...early, gateway: { target: 1, gatewayId: null } };
    expect(onGateway(unnamed, A).places).toEqual([place("otto")]);
    expect(onGateway(unnamed, A).gateway).toEqual(A);
    // Its identity unknown again for a moment, then the same: the same history, unchanged, so
    // the shell has nothing to keep again on every render.
    const unknown = { target: 1, gatewayId: null };
    expect(onGateway(visits, unknown)).toBe(visits);
    expect(onGateway(onGateway(visits, unknown), A)).toBe(visits);
  });
});

describe("the keys", () => {
  const key = (over: Partial<KeyboardEvent>) => ({
    key: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 0,
    getModifierState: () => false,
    ...over,
  });

  it("F-625: are ⌘[ and ⌘] on a Mac, Alt+Left and Alt+Right elsewhere", () => {
    expect(historyKeyStep(key({ metaKey: true, key: "[" }), true, false)).toBe(-1);
    expect(historyKeyStep(key({ metaKey: true, key: "]" }), true, false)).toBe(1);
    expect(historyKeyStep(key({ altKey: true, key: "ArrowLeft" }), true, false)).toBe(0);
    expect(historyKeyStep(key({ altKey: true, key: "ArrowLeft" }), false, false)).toBe(-1);
    expect(historyKeyStep(key({ altKey: true, key: "ArrowRight" }), false, false)).toBe(1);
    expect(historyKeyStep(key({ ctrlKey: true, key: "[" }), false, false)).toBe(0);
    expect(historyKeyStep(key({ metaKey: true, shiftKey: true, key: "[" }), true, false)).toBe(0);
    expect(historyKeyStep(key({ key: "[" }), true, false)).toBe(0);
  });

  it("#312: local Back uses Alt+Left off Mac, ⌘[ on Mac and keeps Ctrl+[ for files and links", () => {
    const left = key({ altKey: true, key: "ArrowLeft" });
    const bracket = key({ metaKey: true, key: "[" });
    const ctrl = key({ ctrlKey: true, key: "[" });
    expect(localBackKey(left, false, false)).toBe(true);
    expect(localBackKey(left, true, false)).toBe(false);
    expect(localBackKey(bracket, true, false)).toBe(true);
    expect(localBackKey(bracket, false, false)).toBe(false);
    expect(localBackKey(ctrl, false, false)).toBe(true);
    expect(localBackKey({ ...ctrl, altKey: true }, false, false)).toBe(false);
    expect(localBackKey({ ...left, ctrlKey: true }, false, false)).toBe(false);
    expect(localBackKey({ ...left, shiftKey: true }, false, false)).toBe(false);
    expect(localBackKey({ ...left, key: "ArrowRight" }, false, false)).toBe(false);
    expect(localBackKey(left, false, true)).toBe(false);
    expect(localBackKey(ctrl, false, true)).toBe(false);
  });

  it("#312: history leaves composition, AltGraph and a key already used by a control alone", () => {
    for (const input of [
      { isComposing: true },
      { keyCode: 229 },
      { getModifierState: (name: string) => name === "AltGraph" },
      { defaultPrevented: true },
    ]) {
      expect(historyKeyStep(key({ altKey: true, key: "ArrowLeft", ...input }), false, false)).toBe(
        0,
      );
      expect(historyKeyStep(key({ metaKey: true, key: "]", ...input }), true, false)).toBe(0);
      expect(localBackKey(key({ ctrlKey: true, key: "[", ...input }), false, false)).toBe(false);
    }
  });

  it("F-625: do nothing while a text field with text has focus", () => {
    expect(historyKeyStep(key({ metaKey: true, key: "[" }), true, true)).toBe(0);
    expect(historyKeyStep(key({ altKey: true, key: "ArrowLeft" }), false, true)).toBe(0);
  });
});

describe("a two-finger swipe", () => {
  const wheel = (deltaX: number, deltaY = 0, ctrlKey = false) => ({
    deltaX,
    deltaY,
    deltaMode: 0,
    ctrlKey,
  });
  /** Wheel events 16 ms apart, each step's result. */
  const run = (deltas: number[], onScroller = false, start: Swipe | null = null) => {
    let swipe = start;
    const steps: number[] = [];
    deltas.forEach((dx, index) => {
      const next = swipeStep(swipe, wheel(dx), 1000 + index * 16, () => onScroller);
      swipe = next.swipe;
      steps.push(next.step);
    });
    return { steps, swipe };
  };

  it("F-625: to the right goes back, to the left forward, once for the whole swipe and its glide", () => {
    expect(run([-30, -40, -60, -80, -50, -20, -5]).steps).toEqual([0, 0, -1, 0, 0, 0, 0]);
    expect(run([30, 40, 60]).steps).toEqual([0, 0, 1]);
    // A short sideways nudge goes nowhere.
    expect(run([-30, -40]).steps).toEqual([0, 0]);
  });

  it("F-625: a swipe that began over something that scrolls sideways scrolls it and does not go back", () => {
    expect(run([-30, -40, -60, -80], true).steps).toEqual([0, 0, 0, 0]);
  });

  it("F-625: a scroll mostly up or down, and a pinch, do not go back", () => {
    let swipe: Swipe | null = null;
    const steps: number[] = [];
    for (const [index, [dx, dy]] of [
      [-50, 80],
      [-60, 90],
      [-70, 60],
    ].entries()) {
      const next = swipeStep(swipe, wheel(dx!, dy), 1000 + index * 16, () => false);
      swipe = next.swipe;
      steps.push(next.step);
    }
    expect(steps).toEqual([0, 0, 0]);
    expect(swipeStep(null, wheel(-400, 0, true), 0, () => false).step).toBe(0);
  });

  it("F-625: after a pause, the next swipe is a new one", () => {
    const first = run([-200]);
    expect(first.steps).toEqual([-1]);
    const later = swipeStep(first.swipe, wheel(-200), 1000 + SWIPE_GAP_MS + 1, () => false);
    expect(later.step).toBe(-1);
    const glide = swipeStep(first.swipe, wheel(-200), 1000 + SWIPE_GAP_MS - 1, () => false);
    expect(glide.step).toBe(0);
  });
});
