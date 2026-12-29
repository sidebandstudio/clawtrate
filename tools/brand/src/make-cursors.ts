// Draws the pointer a bot uses on a Mac: the app's own pointer and a Clawling at its side, once in
// each bot colour and once in mint, for a bot whose colour isn't known.
//
//   CUA_DRIVER_BINARY=/absolute/path/to/cua-driver pnpm brand:cursors
//
// It needs the driver at the version `tools/credits/manual.json` names, with `cua-cursor-theme`
// beside it, and only its commands that compile artwork: nothing here starts it or touches the Mac.
// The files it writes are the ones packaging puts in the app. The driver takes a canvas of 128
// units, and shows it 42 points wide.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_COLORS,
  AVATAR_INK,
  AVATAR_WHITE,
  avatarScene,
  avatarVariation,
  firstChoice,
  type AvatarColor,
  type AvatarShape,
} from "../../../packages/core/src/avatar.ts";

export const CURSORS_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/desktop/resources/cursors",
);
export type CursorColor = AvatarColor | "mint";
export const CURSOR_COLORS: CursorColor[] = ["mint", ...AVATAR_ALL_COLOR_NAMES];
export const cursorId = (color: CursorColor) => `dev.clawtrate.cursor.${color}`;
const MINT = "#4ceac4";

/** Where a press lands. The pointer never moves about it. */
export const CURSOR_TIP = [17, 18] as const;
/** `PointerIcon` in packages/ui/src/icons.tsx, from its tip, and its size here. */
const POINTER = [
  [0, 0],
  [9, 4.25],
  [5.1, 5.6],
  [3.75, 9.5],
] as const;
const POINTER_SIZE = 6.4;
/** The avatar's grid on the canvas: behind the pointer and smaller, so its point is seen first. */
const GRID = { x: 55, y: 42, size: 1.65 };
/** How much wider than the drawing the dark edge and the white one within it are. */
const EDGES = [
  [AVATAR_INK, 9],
  [AVATAR_WHITE, 5],
] as const;

/** Each motion's frames, at 30 a second. The first is the still for Reduce motion. */
const MOTIONS = { rest: 72, look: 48, work: 24 } as const;
export type CursorMotion = keyof typeof MOTIONS;
/** What the driver shows a bot doing. */
export const CURSOR_ACTIONS: Record<string, CursorMotion> = {
  idle: "rest",
  observe: "look",
  record: "look",
  click: "work",
  drag: "work",
  scroll: "work",
  text: "work",
  key: "work",
  navigate: "work",
  app: "work",
  transfer: "work",
  system: "work",
};

type Json = Record<string, unknown>;
type Vertex = { at: number[]; in: number[]; out: number[] };
/** One line or filled form of the drawing, on the canvas. */
type Piece = {
  name: string;
  path: Json;
  fill?: string;
  stroke?: string;
  width: number;
  round: boolean;
  /** What it turns about, for an arm. */
  shoulder?: number[];
};

const fixed = (k: unknown) => ({ a: 0, k });
const round = (n: number) => Math.round(n * 1000) / 1000;

function shape(vertices: Vertex[], closed: boolean): Json {
  const [v, i, o] = (["at", "in", "out"] as const).map((key) =>
    vertices.map((vertex) => vertex[key].map(round)),
  );
  return { ty: "sh", ks: fixed({ c: closed, v, i, o }) };
}

/** Reads the path commands the avatars use, each with one set of numbers, as absolute points. */
function pathOf(d: string, place: (x: number, y: number) => number[]): Json {
  const vertices: Vertex[] = [];
  const to = ([x = 0, y = 0]: number[]) =>
    vertices.push({ at: place(x, y), in: [0, 0], out: [0, 0] });
  const away = (from: Vertex, x: number, y: number) =>
    place(x, y).map((value, axis) => value - from.at[axis]!);
  for (const [, command, rest] of d.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest!.match(/-?[\d.]+/g) ?? []).map(Number);
    const last = vertices.at(-1)!;
    if (command === "M" || command === "L") to(n);
    else if (command === "H") {
      to([n[0]!, 0]);
      vertices.at(-1)!.at[1] = last.at[1]!;
    } else if (command === "C" || command === "S") {
      if (command === "S") last.out = last.in.map((value) => -value);
      else last.out = away(last, n[0]!, n[1]!);
      const [cx, cy, x, y] = n.slice(-4);
      to([x!, y!]);
      vertices.at(-1)!.in = away(vertices.at(-1)!, cx!, cy!);
    } else if (command === "Q") {
      last.out = away(last, n[0]!, n[1]!).map((value) => (value * 2) / 3);
      to([n[2]!, n[3]!]);
      vertices.at(-1)!.in = away(vertices.at(-1)!, n[0]!, n[1]!).map((value) => (value * 2) / 3);
    } else if (command !== "Z") throw new Error(`The avatars draw with ${command} now.`);
  }
  return shape(vertices, d.endsWith("Z"));
}

/** Part of a circle, from an angle and as far round as a claw is closed. */
function arc(cx: number, cy: number, r: number, from: number, turn: number): Json {
  const steps = 4;
  const each = turn / steps;
  const reach = r * (4 / 3) * Math.tan(each / 4);
  const vertices = Array.from({ length: steps + 1 }, (_, step) => {
    const angle = from + each * step;
    const [x, y] = [Math.cos(angle), Math.sin(angle)];
    return {
      at: [cx + r * x, cy + r * y],
      in: [reach * y, -reach * x],
      out: [-reach * y, reach * x],
    };
  });
  return shape(vertices, false);
}

/** The Clawling's pieces, back to front, from the drawing every screen shows. */
function clawling(color: CursorColor): Piece[] {
  // Resting, a Clawling has nothing beside it.
  const named = color === "mint" ? "green" : color;
  const scene = avatarScene(firstChoice("clawling", named), "idle", avatarVariation(""));
  const paint = (hex: string) => (color === "mint" && hex === AVATAR_COLORS.green ? MINT : hex);
  const pieces: Piece[] = [];
  function walk(
    each: AvatarShape,
    held: { fill?: string; name: string; shoulder?: number[] },
    x = 0,
    y = 0,
  ) {
    // Our edges go round everything, so the avatar's own goes. A lid shows only as it blinks.
    if (each.part === "edge" || each.clip) return;
    const place = (px: number, py: number) => [
      GRID.x + GRID.size * (x + px),
      GRID.y + GRID.size * (y + py),
    ];
    const name = each.part ?? held.name;
    const fill = each.fill ?? held.fill;
    if (each.kind === "group") {
      // The outer groups shrink the creature and undo it again. Only an eye's moves it.
      const [ex, ey] = name === "eye" ? each.transform!.match(/-?[\d.]+/g)!.map(Number) : [0, 0];
      const next = {
        ...{ ...held, name },
        ...(fill && { fill }),
        ...(name === "arm" && { shoulder: place(...each.origin!) }),
      };
      for (const child of each.children) walk(child, next, x + ex!, y + ey!);
      return;
    }
    let path: Json;
    if (each.kind === "path") path = pathOf(each.d, place);
    else if (each.kind === "circle") {
      const [cx, cy] = place(each.cx, each.cy);
      const from = each.transform ? Number(each.transform.match(/-?[\d.]+/)![0]) : 0;
      const turn = ((each.dash?.[0] ?? 100) / 100) * 2 * Math.PI;
      path = arc(cx!, cy!, each.r * GRID.size, (from * Math.PI) / 180, turn);
    } else throw new Error(`A Clawling has a ${each.kind} now.`);
    pieces.push({
      ...{ name, path, width: (each.strokeWidth ?? 0) * GRID.size, round: each.round === true },
      ...(fill && fill !== "none" && { fill: paint(fill) }),
      ...(each.stroke && { stroke: paint(each.stroke) }),
      ...(held.shoulder && { shoulder: held.shoulder }),
    });
  }
  walk(scene.root, { name: "body" });
  return pieces;
}

function pointer(color: CursorColor): Piece {
  const at = POINTER.map(([x, y]) => [
    CURSOR_TIP[0] + x * POINTER_SIZE,
    CURSOR_TIP[1] + y * POINTER_SIZE,
  ]);
  const path = shape(
    at.map((each) => ({ at: each, in: [0, 0], out: [0, 0] })),
    true,
  );
  const fill = color === "mint" ? MINT : AVATAR_COLORS[color];
  return { name: "pointer", path, fill, width: 0, round: true };
}

/** One motion of the pointer in one colour, as the Lottie animation the driver compiles. */
export function cursorAnimation(motion: CursorMotion, color: CursorColor) {
  const length = MOTIONS[motion];
  const rgba = (hex: string) =>
    fixed([...[1, 3, 5].map((i) => round(parseInt(hex.slice(i, i + 2), 16) / 255)), 1]);
  /** Stops as [how far through the motion, value], or one value that holds. */
  const eased = (stops: number[][] | number[] | number) =>
    Array.isArray(stops) && Array.isArray(stops[0])
      ? {
          a: 1,
          k: (stops as number[][]).map(([at, ...s]) => ({
            ...{ t: Math.round(at! * (length - 1)), s },
            ...{ i: { x: [0.68], y: [1] }, o: { x: [0.32], y: [0] } },
          })),
        }
      : fixed(stops);
  const layers: Json[] = [];
  function draw({ name, path, shoulder }: Piece, paints: Json[]) {
    const [x = 0, y = 0] = shoulder ?? [];
    // Both arms in turn, as a Clawling at work types.
    const side = x < GRID.x + 20 * GRID.size ? 1 : -1;
    const turn = [0, 12 * side, 0, -12 * side, 0].map((angle, step) => [step / 4, angle]);
    const glance = [0, 0, -2, -2, 2, 2, 0].map((dx, step) => [step / 6, dx, 0, 0]);
    // The pupils are all of an eye that closes: its white goes with them.
    const blink = [0, 0.86, 0.9, 0.95, 1].map((at) => [at, at === 0.9 ? 0 : 100]);
    layers.push({
      ...{ ty: 4, nm: name, ind: layers.length + 1, ddd: 0, sr: 1, ip: 0, op: length, st: 0 },
      ks: {
        a: fixed([x, y, 0]),
        p: eased(motion === "look" && name === "pupil" ? glance : [x, y, 0]),
        s: fixed([100, 100, 100]),
        r: eased(motion === "work" && shoulder ? turn : 0),
        o: eased(motion === "rest" && (name === "pupil" || name === "white") ? blink : 100),
      },
      shapes: [path, ...paints],
    });
  }
  const pen = (hex: string, width: number, cap: boolean): Json => ({
    ...{ ty: "st", c: rgba(hex), o: fixed(100), w: fixed(round(width)) },
    ...{ lc: cap ? 2 : 1, lj: 2 },
  });
  const creature = clawling(color).map((piece) =>
    piece.fill === AVATAR_WHITE && piece.name === "eye" ? { ...piece, name: "white" } : piece,
  );
  for (const all of [creature, [pointer(color)]]) {
    for (const [hex, wider] of EDGES)
      for (const piece of all)
        if (!["mouth", "white", "pupil"].includes(piece.name))
          draw(piece, [pen(hex, piece.width + wider, true)]);
    for (const piece of all)
      draw(piece, [
        ...(piece.fill ? [{ ty: "fl", c: rgba(piece.fill), o: fixed(100), r: 1 }] : []),
        ...(piece.stroke ? [pen(piece.stroke, piece.width, piece.round)] : []),
      ]);
  }
  return {
    ...{ v: "5.12.2", w: 128, h: 128, fr: 30, ip: 0, op: length, nm: motion, ddd: 0, assets: [] },
    // Lottie lists the front first.
    layers: layers.toReversed(),
  };
}

/** Compiles the pointer in one colour to `<id>.cua-theme` in `folder`. */
function makeCursor(driver: string, color: CursorColor, folder: string) {
  const work = mkdtempSync(join(tmpdir(), "cursor-"));
  try {
    const motions = Object.keys(MOTIONS) as CursorMotion[];
    const actions = Object.entries(CURSOR_ACTIONS).map(([name, animation]) => [
      name,
      { animation, still_frame: 0 },
    ]);
    const files: Record<string, unknown> = {
      "manifest.json": { version: "2", animations: motions.map((id) => ({ id })) },
      "cua/theme.json": {
        ...{ schema: "cua.cursor-theme/2", id: cursorId(color), name: `Clawling ${color}` },
        ...{ version: "1.0.0", author: "Clawtrate", license: "MIT" },
        compatibility: { profile: "cua-driver-actions-v2", semantics: 2 },
        canvas: { width: 128, height: 128, fps: 30 },
        hotspot: { x: CURSOR_TIP[0], y: CURSOR_TIP[1] },
        actions: Object.fromEntries(actions),
      },
    };
    for (const id of motions) files[`a/${id}.json`] = cursorAnimation(id, color);
    for (const [name, value] of Object.entries(files)) {
      const file = join(work, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(value));
      // The archive keeps times, and the same artwork has to give the same file.
      utimesSync(file, 1_704_067_200, 1_704_067_200);
    }
    const compiled = join(folder, `${cursorId(color)}.cua-theme`);
    rmSync(compiled, { force: true });
    const env = { HOME: work, TMPDIR: work, PATH: "/usr/bin:/bin", TZ: "UTC" };
    const art = join(work, "art.lottie");
    execFileSync("/usr/bin/zip", ["-Xq", art, ...Object.keys(files)], { cwd: work, env });
    const compiler = join(dirname(driver), "cua-cursor-theme");
    for (const args of [
      ["validate", art],
      ["build", art, "--output", compiled],
    ])
      execFileSync(compiler, args, { env, timeout: 60_000 });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const driver = process.env.CUA_DRIVER_BINARY;
  if (!driver) throw new Error("Set CUA_DRIVER_BINARY to the driver's absolute path.");
  mkdirSync(CURSORS_PATH, { recursive: true });
  for (const color of CURSOR_COLORS) makeCursor(driver, color, CURSORS_PATH);
  console.log(`wrote ${CURSOR_COLORS.length} pointers`);
}
