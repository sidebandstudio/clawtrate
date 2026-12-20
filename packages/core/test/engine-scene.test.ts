import { expect, it } from "vitest";
import { repairFor, type Repair } from "../src/engine-repair.ts";
import { garage, playRepair, repairFrame, type Part } from "../src/engine-scene/index.ts";

it("#3652: checks, waiting for bots and installing for the next start cannot play an update", () => {
  const versions = { from: "1.0.0", to: "1.1.0" };
  expect(repairFor(undefined)).toBeNull();
  expect(repairFor({ phase: "checking" })).toBeNull();
  expect(repairFor({ phase: "waiting" })).toBeNull();
  expect(repairFor({ phase: "available", current: versions.from, newest: versions.to })).toBeNull();
  expect(repairFor({ phase: "current", current: versions.from, asked: true })).toBeNull();
  expect(repairFor({ phase: "failed", reason: "no-feed" })).toBeNull();
  expect(repairFor({ phase: "failed", reason: "no-feed", asked: true })).toBe("failed");
  expect(repairFor({ phase: "rolled-back", version: versions.from })).toBe("failed");
  expect(repairFor({ phase: "updated", ...versions, atNextStart: true })).toBeNull();
  expect(repairFor({ phase: "updated", ...versions })).toBe("updated");
});

it("#3652: the garage has every moving part and accepts only a short numeric plate", () => {
  const svg = garage(true, "0.12.34");
  expect(svg).toContain(">0.12.34</text>");
  for (const version of [null, "0.1.0-beta.1", "2026.10.1", "</text><image/>"]) {
    expect(garage(false, version)).toMatch(/<text [^>]+><\/text>/);
  }
  const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
  for (const ref of svg.matchAll(/(?:href="#|url\(#)([\w-]+)/g)) expect(ids).toContain(ref[1]);
  const groups = new Set([...svg.matchAll(/<g id="([^"]+)"/g)].map((match) => match[1]));
  for (const phase of ["updating", "restarting", "updated", "failed"] as const) {
    for (const id of repairFrame(phase, null).keys()) expect(groups.has(id), id).toBe(true);
  }
});

function point(piece: Part, x: number, y = 0) {
  const [a, b, c, d, tx, ty] = piece.matrix!;
  return [a * x + c * y + tx, b * x + d * y + ty] as const;
}

it("#3652: the wrench stays seated on both bolts and in the Clawling's grip", () => {
  let worst = 0;
  for (let step = 0; step < 492; step++) {
    const t = step / 60;
    const frame = repairFrame("updating", t);
    const wrench = frame.get("wrench")!;
    const hand = point(frame.get("reach")!, 100);
    const grip = point(wrench, -62);
    worst = Math.max(worst, Math.hypot(grip[0] - hand[0], grip[1] - hand[1]));
    if (t <= 3.36 || t >= 8.16) expect(point(wrench, 0)).toEqual([289, 145]);
    if (t >= 4.04 && t <= 7.61) expect(point(wrench, 0)).toEqual([310, 169]);
  }
  expect(worst).toBeLessThan(0.001);
});

it("#3652: even a long restart or rollback keeps the hood open and the headlights off", () => {
  for (const phase of ["updating", "restarting", "failed"] as const) {
    for (const t of [null, 0, 1, 2.68, 3, 4.9, 8.2, 11.2, 12.4, 13, 59.9, 300, 7200]) {
      const frame = repairFrame(phase, t);
      expect(frame.get("hoodOutside")?.opacity).toBe(0);
      expect(frame.get("lights")?.opacity).toBe(0);
      expect(frame.get("kiss")?.opacity).toBe(0);
    }
  }
  expect(repairFrame("restarting", 1).get("puffA")?.opacity).toBeGreaterThan(0);
  for (const t of [null, 1.5, 60]) {
    const frame = repairFrame("updated", t);
    expect(frame.get("hoodOutside")?.opacity).toBe(1);
    expect(frame.get("lights")?.opacity).toBeGreaterThan(0);
  }
});

it("#3652: a still pose requests no animation frames and results settle without a timer", () => {
  const waiting = new Map<number, (now: number) => void>();
  let requests = 0;
  const clock = {
    requestAnimationFrame(tick: (now: number) => void) {
      waiting.set(++requests, tick);
      return requests;
    },
    cancelAnimationFrame(id: number) {
      waiting.delete(id);
    },
  };
  const advance = (now: number) => {
    const tick = waiting.get(requests)!;
    waiting.delete(requests);
    tick(now);
  };
  const drawn = new Map<string, Part>();
  const start = (phase: Repair, motion: boolean) =>
    playRepair(phase, motion, (id, piece) => drawn.set(id, piece), clock);
  for (const phase of ["updating", "restarting", "updated", "failed"] as const) {
    start(phase, false)();
    expect(drawn.get("wrench")).toEqual(repairFrame(phase, null).get("wrench"));
    expect(requests).toBe(0);
  }
  for (const phase of ["updating", "restarting", "updated", "failed"] as const) {
    const stop = start(phase, true);
    advance(1000);
    advance(9000);
    expect(waiting.size).toBe(phase === "updated" || phase === "failed" ? 0 : 1);
    stop();
    expect(waiting.size).toBe(0);
  }
});
