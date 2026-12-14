import { AVATAR_ALL_COLOR_NAMES, AVATAR_COLORS } from "@clawtrate/core";
import { expect } from "vitest";
import { DARK, LIGHT, type Palette } from "../src/theme/tokens.ts";
import {
  env,
  layout,
  near,
  notSee,
  rgb,
  screen,
  scrollTo,
  see,
  shoot,
  simctlOnce,
  steps,
  still,
  tap,
  until,
} from "./harness.ts";

const option = (id: string) => ({ id: `creature-${id}` });
const lastColor = AVATAR_ALL_COLOR_NAMES.at(-1)!;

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
  stroke: number[],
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
      band.some((paint) => near(paint, stroke, 12)),
      `${id} edge: ${band}`,
    ).toBe(selected);
    // A filled tile in the stroke colour would pass an edge-only check.
    expect(near(read(3), stroke, 12), `${id} inside`).toBe(false);
  }
}

function checkControls(
  at: Positions,
  pixel: ReturnType<typeof screen>,
  palette: Palette,
  shell: string,
  color: string,
) {
  const stroke = rgb(palette["text-muted"]);
  for (const id of ["spiral", "turret", "dome", "spotted"])
    expectRing(at, pixel, `shell-${id}`, shell === id, stroke);
  for (const id of AVATAR_ALL_COLOR_NAMES) {
    const { x1, x2, y1, y2 } = bounds(at, option(id).id);
    expect(near(pixel((x1 + x2) / 2, (y1 + y2) / 2), rgb(AVATAR_COLORS[id])), `${id} swatch`).toBe(
      true,
    );
    expectRing(at, pixel, id, id === color, stroke);
  }
}

// Measure the coloured shell in the large picture above the picker, clear of
// its thumbnails and the eyes, which can blink. The turret's tip sits to
// the right of the spiral's crown. Recolouring it keeps that same silhouette.
function preview(
  at: Positions,
  pixel: ReturnType<typeof screen>,
  name: string,
  color: "blue" | "pink",
) {
  const picker = bounds(at, option("clawling").id);
  const close = bounds(at, "new-bot-close");
  // The families' row is centred, Shellfolk in its middle.
  const middle = bounds(at, option("shellfolk").id);
  const width = middle.x1 + middle.x2;
  const ink = rgb(AVATAR_COLORS[color]);
  const other = rgb(AVATAR_COLORS[color === "blue" ? "pink" : "blue"]);
  const points: { x: number; y: number }[] = [];
  let wrongColor = 0;
  for (let y = close.y2 + 1; y < picker.y1; y++) {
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

async function inBothThemes<T>(
  name: string,
  at: Positions,
  inspect: (pixel: ReturnType<typeof screen>, palette: Palette) => T,
) {
  const next = bounds(at, "new-bot-next");
  const results: T[] = [];
  try {
    for (const [scheme, palette] of [
      ["light", LIGHT],
      ["dark", DARK],
    ] as const) {
      simctlOnce(["ui", env.device, "appearance", scheme]);
      const pixel = await until(
        `the open New bot sheet to redraw in ${scheme}`,
        async () => {
          const read = screen(next.x1 + next.x2);
          return near(read(next.x1 / 2, next.y1 + 4), rgb(palette.bg)) ? read : null;
        },
        20_000,
      );
      await shoot(name, scheme);
      results.push(inspect(pixel, palette));
    }
  } finally {
    simctlOnce(["ui", env.device, "appearance", "light"]);
  }
  return results;
}

async function inspectChoice(shell: string, color: "blue" | "pink") {
  const name = `creature-${shell}-${color}`;
  const at = await layout();
  const lastSwatch = at.get(option(lastColor).id)?.[0];
  const fits = lastSwatch && lastSwatch.y2 <= bounds(at, "new-bot-next").y1;
  const shapes = await inBothThemes(name, at, (pixel, palette) => {
    if (fits) checkControls(at, pixel, palette, shell, color);
    return preview(at, pixel, name, color);
  });
  if (!fits) {
    // The accessibility frame can include swatches clipped behind the fixed footer.
    await steps(name, [
      { swipe: { start: "90%,75%", end: "90%,35%", duration: 400 } },
      still,
      see(option(lastColor)),
    ]);
    const controls = await layout();
    await inBothThemes(`${name}-controls`, controls, (pixel, palette) =>
      checkControls(controls, pixel, palette, shell, color),
    );
  }
  return shapes;
}

export async function checkCreaturePreview() {
  const topOfPicker = [
    { swipe: { start: "90%,32%", end: "90%,78%", duration: 400 } },
    still,
    see({ id: "new-bot-picture" }),
  ];
  await steps("creature-open", [
    tap({ id: "new-bot-open" }),
    still,
    // Name opens focused; the job field's Done puts the keyboard away.
    tap({ id: "new-bot-job" }),
    { pressKey: "Enter" },
    still,
    see({ id: "new-bot-picture", text: "Change picture.*" }),
    notSee(option("clawling")),
  ]);
  // The parts are folded away: the name, the job and Next are in view without scrolling.
  const closed = await layout();
  expect(bounds(closed, "new-bot-job").y2).toBeLessThanOrEqual(bounds(closed, "new-bot-foot").y1);
  await shoot("new-bot-look");
  await steps("creature-change-picture", [
    tap({ id: "new-bot-picture" }),
    still,
    ...["clawling", "shellfolk", "lantern"].map((id) => see(option(id))),
  ]);
  await shoot("new-bot-look-open");
  await steps("creature-parts", [
    see(option("body-dome")),
    scrollTo(option("claws-big"), "DOWN"),
    see(option("eyes-pair")),
    see(option("claws-even")),

    scrollTo(option("lantern"), "UP"),
    tap(option("lantern")),
    scrollTo(option("eyes-one"), "DOWN"),
    see(option("body-bell")),
    see(option("lure-hook")),
    see(option("eyes-two")),

    scrollTo(option("shellfolk"), "UP"),
    tap(option("shellfolk")),
    ...topOfPicker,
  ]);
  const spiral = await inspectChoice("spiral", "blue");
  await steps("creature-change-shell", [tap(option("shell-turret")), ...topOfPicker]);
  const turret = await inspectChoice("turret", "blue");
  await steps("creature-change-color", [
    scrollTo(option("pink"), "DOWN"),
    tap(option("pink")),
    ...topOfPicker,
  ]);
  const pink = await inspectChoice("turret", "pink");
  for (const [i, before] of spiral.entries()) {
    const after = turret[i]!;
    expect(after.tip - before.tip, "the turret tip moved right").toBeGreaterThan(11);
    expect(after.height - before.height, "the turret is taller").toBeGreaterThan(3);
    expect(Math.abs(pink[i]!.tip - after.tip)).toBeLessThan(2);
    expect(Math.abs(pink[i]!.height - after.height)).toBeLessThan(2);
    expect(Math.abs(pink[i]!.area - after.area)).toBeLessThan(after.area * 0.05);
  }
  await steps("creature-close", [tap({ id: "new-bot-close" }), see({ id: "home" })]);
}
