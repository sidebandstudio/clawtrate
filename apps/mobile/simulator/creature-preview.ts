import { AVATAR_COLORS } from "@clawtrate/core";
import { expect } from "vitest";
import { LIGHT } from "../src/theme/tokens.ts";
import { layout, near, rgb, screen, scrollTo, see, shoot, steps, still, tap } from "./harness.ts";

const option = (id: string) => ({ id: `creature-${id}` });
const colors = ["green", "blue", "orchid", "violet", "yellow", "pink", "sky", "lime"] as const;

type Positions = Awaited<ReturnType<typeof layout>>;
function bounds(at: Positions, id: string) {
  const boxes = at.get(id) ?? [];
  expect(boxes, id).toHaveLength(1);
  return boxes[0]!;
}

// The AX frame is rounded to points. Look across the edge in thirds of a point
// for the thin stroke, at the middle of all four sides, clear of the drawing.
function expectRing(
  at: Positions,
  pixel: ReturnType<typeof screen>,
  id: string,
  selected: boolean,
) {
  const { x1, x2, y1, y2 } = bounds(at, option(id).id);
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const edges = [
    (d: number) => pixel(x1 + d, cy),
    (d: number) => pixel(x2 - d, cy),
    (d: number) => pixel(cx, y1 + d),
    (d: number) => pixel(cx, y2 - d),
  ];
  for (const read of edges) {
    const band = [-1, -2 / 3, -1 / 3, 0, 1 / 3, 2 / 3, 1, 4 / 3, 5 / 3].map(read);
    expect(
      band.some((paint) => near(paint, rgb(LIGHT["text-muted"]), 12)),
      `${id} edge: ${band}`,
    ).toBe(selected);
    // A filled tile in the stroke colour would pass an edge-only check.
    expect(near(read(3), rgb(LIGHT["text-muted"]), 12), `${id} inside`).toBe(false);
  }
}

async function controls(shell: string, color: string) {
  const name = `creature-${shell}-${color}-controls`;
  await steps(name, [
    scrollTo(option("lime"), "DOWN"),
    still,
    ...colors.map((id) => see(option(id))),
    ...["spiral", "turret", "dome", "spotted"].map((id) => see(option(`shell-${id}`))),
  ]);
  await shoot(name);
  const at = await layout();
  const next = bounds(at, "new-bot-next");
  const pixel = screen(next.x1 + next.x2);
  for (const id of ["spiral", "turret"]) expectRing(at, pixel, `shell-${id}`, shell === id);
  for (const id of colors) {
    const { x1, x2, y1, y2 } = bounds(at, option(id).id);
    expect(near(pixel((x1 + x2) / 2, (y1 + y2) / 2), rgb(AVATAR_COLORS[id])), `${id} swatch`).toBe(
      true,
    );
    expectRing(at, pixel, id, id === color);
  }
}

// Measure the coloured shell in the large picture above Name, clear of the
// picker thumbnails and the eyes, which can blink. The turret's tip sits to
// the right of the spiral's crown. Recolouring it keeps that same silhouette.
async function preview(shell: string, color: "blue" | "pink") {
  const name = `creature-${shell}-${color}-preview`;
  await steps(name, [
    { swipe: { start: "90%,32%", end: "90%,78%", duration: 400 } },
    still,
    see({ id: "new-bot-name" }),
  ]);
  await shoot(name);
  const at = await layout();
  const field = bounds(at, "new-bot-name");
  const close = bounds(at, "new-bot-close");
  const width = field.x1 + field.x2;
  const pixel = screen(width);
  const ink = rgb(AVATAR_COLORS[color]);
  const other = rgb(AVATAR_COLORS[color === "blue" ? "pink" : "blue"]);
  const points: { x: number; y: number }[] = [];
  let wrongColor = 0;
  for (let y = close.y2 + 1; y < field.y1; y++) {
    for (let x = Math.round(width / 2) - 60; x <= width / 2 + 60; x++) {
      const paint = pixel(x, y);
      if (near(paint, ink)) points.push({ x, y });
      if (near(paint, other)) wrongColor++;
    }
  }
  expect(wrongColor, name).toBe(0);
  expect(points.length, name).toBeGreaterThan(600);
  const top = Math.min(...points.map((p) => p.y));
  const height = Math.max(...points.map((p) => p.y)) - top;
  const xs = points.map((p) => p.x);
  expect(Math.max(...xs) - Math.min(...xs), `${name} shell width in points`).toBeGreaterThan(37);
  expect(height, `${name} shell height in points`).toBeGreaterThan(40);
  const tip = points.filter((p) => p.y <= top + 3);
  return { tip: tip.reduce((sum, p) => sum + p.x, 0) / tip.length, height, area: points.length };
}

export async function checkCreaturePreview() {
  await steps("creature-open", [
    tap({ id: "new-bot-open" }),
    still,
    "hideKeyboard",
    ...["clawling", "shellfolk", "lantern"].map((id) => see(option(id))),
    see(option("body-dome")),
    scrollTo(option("claws-big"), "DOWN"),
    see(option("eyes-pair")),
    see(option("claws-even")),
  ]);
  await shoot("creature-clawling");
  await steps("creature-lantern", [
    scrollTo(option("lantern"), "UP"),
    tap(option("lantern")),
    scrollTo(option("eyes-one"), "DOWN"),
    see(option("body-bell")),
    see(option("lure-hook")),
    see(option("eyes-two")),
  ]);
  await shoot("creature-lantern");
  await steps("creature-shellfolk", [
    scrollTo(option("shellfolk"), "UP"),
    tap(option("shellfolk")),
  ]);
  const spiral = await preview("spiral", "blue");
  await controls("spiral", "blue");
  await steps("creature-change-shell", [tap(option("shell-turret"))]);
  const turret = await preview("turret", "blue");
  expect(turret.tip - spiral.tip, "the turret tip moved right").toBeGreaterThan(11);
  expect(turret.height - spiral.height, "the turret is taller").toBeGreaterThan(3);
  await controls("turret", "blue");
  await steps("creature-change-color", [tap(option("pink"))]);
  const pink = await preview("turret", "pink");
  expect(Math.abs(pink.tip - turret.tip)).toBeLessThan(2);
  expect(Math.abs(pink.height - turret.height)).toBeLessThan(2);
  expect(Math.abs(pink.area - turret.area)).toBeLessThan(turret.area * 0.05);
  await controls("turret", "pink");
  await steps("creature-close", [tap({ id: "new-bot-close" }), see({ id: "home" })]);
}
