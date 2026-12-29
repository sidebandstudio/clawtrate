// The shared avatar spec (avatar.ts; visual-language.md section 5).
import { describe, expect, it } from "vitest";
import {
  AVATAR_CHOICE_VERSION,
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_COLOR_NAMES,
  AVATAR_COLORS,
  AVATAR_FACEWEAR,
  AVATAR_FAMILIES,
  AVATAR_HEADWEAR,
  AVATAR_MOTIONS,
  AVATAR_NECKWEAR,
  AVATAR_PNG_KEYWORD,
  AVATAR_PNG_KEYWORD_V2,
  AVATAR_PARTS,
  AVATAR_STATES,
  avatarFor,
  avatarPose,
  avatarScene,
  avatarVariation,
  choiceFromPicture,
  decodeAvatarChoice,
  defaultAvatar,
  encodeAvatarChoice,
  isGuardedColor,
  isKeepablePicture,
  MAX_PICTURE_CHARS,
  parseAvatarChoice,
  readPicture,
  pictureWithChoice,
  type AvatarChoice,
  type AvatarShape,
} from "../src/avatar.ts";
import { fittedBox, sceneBox, sceneOutline, sceneReach } from "./avatar-bounds.ts";
import { readPicture as readPicture300 } from "./avatar-reader-300.ts";

/** Every choice there is: each family with every combination of its parts, in every colour. */
function everyChoice(): AvatarChoice[] {
  const out: AvatarChoice[] = [];
  for (const family of AVATAR_FAMILIES) {
    let partial: Array<Record<string, string>> = [{ family }];
    for (const [key, values] of Object.entries(AVATAR_PARTS[family]))
      partial = partial.flatMap((each) =>
        values.map((value: string) => ({ ...each, [key]: value })),
      );
    for (const each of partial)
      for (const color of AVATAR_ALL_COLOR_NAMES) out.push({ ...each, color } as AvatarChoice);
  }
  return out;
}

function walk(shape: AvatarShape, visit: (shape: AvatarShape) => void): void {
  visit(shape);
  if (shape.kind === "group") for (const child of shape.children) walk(child, visit);
}

function shapes(choice: AvatarChoice, state: (typeof AVATAR_STATES)[number]): AvatarShape[] {
  const all: AvatarShape[] = [];
  walk(avatarScene(choice, state, avatarVariation("atlas")).root, (each) => all.push(each));
  return all;
}

const part = (list: AvatarShape[], name: string) => list.filter((each) => each.part === name);

/** The scene's body, which carries the whole-body motion on the grid. */
const bodyOf = (scene: ReturnType<typeof avatarScene>) =>
  scene.root.children.find((each) => each.part === "creature") as AvatarShape & { kind: "group" };

/** What the creature has beside it on the grid: its laptop, a question, sparks. */
const besideOf = (scene: ReturnType<typeof avatarScene>) =>
  scene.root.children.filter((each) => each.part !== "creature");

/** A real 2×2 PNG: its IHDR, IDAT and IEND chunks. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC";
const png = () => PNG;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesOf(url: string): number[] {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of url.slice(url.indexOf(",") + 1).replace(/=+$/, "")) {
    value = (value << 6) | B64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return out;
}

/** CRC-32 as PNG defines it, written out here so the check does not lean on the code it checks. */
function crc(bytes: number[]): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** The chunks of a PNG data URL, each with whether its checksum holds. */
function chunks(url: string): Array<{ type: string; ok: boolean }> {
  const bytes = bytesOf(url);
  const u32 = (at: number) =>
    ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
  const out: Array<{ type: string; ok: boolean }> = [];
  for (let at = 8; at < bytes.length;) {
    const length = u32(at);
    const body = bytes.slice(at + 4, at + 8 + length);
    out.push({
      type: String.fromCharCode(...body.slice(0, 4)),
      ok: u32(at + 8 + length) === crc(body),
    });
    at += 12 + length;
  }
  return out;
}

describe("choosing a bot's creature from its id", () => {
  it("is always a Clawling, the same on every call, and differs between bots", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `bot-${i}`);
    for (const id of ids) {
      expect(defaultAvatar(id).family).toBe("clawling");
      expect(defaultAvatar(id)).toEqual(defaultAvatar(id));
      expect(avatarVariation(id)).toEqual(avatarVariation(id));
    }
    const distinct = new Set(ids.map((id) => encodeAvatarChoice(defaultAvatar(id))));
    expect(distinct.size).toBeGreaterThan(100);
  });

  it("gives these ids these creatures on every device: the choice is a pure function of the id", () => {
    expect(defaultAvatar("main")).toEqual({
      family: "clawling",
      body: "wide",
      eyes: "single",
      claws: "fiddler",
      color: "blue",
    });
    expect(defaultAvatar("otto")).toEqual({
      family: "clawling",
      body: "tall",
      eyes: "splayed",
      claws: "big",
      color: "sky",
    });
    expect(avatarVariation("otto")).toEqual({ gaze: [0.58, 0.57], blink: 4000 });
  });

  it("pins the hash, the salts and the order of every part list: this corpus covers every body, eyes, claws and colour", () => {
    // Computed once and checked in. A change to the hash, a salt or a list's order moves one of these.
    const table: Array<[string, string, string, string, string, [number, number], number]> = [
      ["main", "wide", "single", "fiddler", "blue", [0, -0.2], 4000],
      ["otto", "tall", "splayed", "big", "sky", [0.58, 0.57], 4000],
      ["bot-0", "round", "pair", "fiddler", "lime", [0, -0.2], 800],
      ["bot-1", "wide", "splayed", "fiddler", "blue", [0.82, 0.25], 1600],
      ["bot-2", "tall", "single", "fiddler", "yellow", [0, 0.7], 0],
      ["bot-3", "dome", "splayed", "big", "lime", [0.58, 0.57], 800],
      ["bot-4", "tall", "splayed", "even", "sky", [-0.82, 0.25], 1600],
      ["bot-5", "dome", "single", "big", "pink", [0.58, 0.57], 4000],
      ["bot-6", "wide", "short", "fiddler", "pink", [0.58, -0.07], 1600],
      ["bot-7", "tall", "short", "fiddler", "violet", [-0.58, -0.07], 800],
      ["bot-14", "round", "pair", "even", "orchid", [0, -0.2], 3200],
      ["bot-18", "round", "single", "fiddler", "green", [0.58, 0.57], 0],
    ];
    for (const [id, body, eyes, claws, color, gaze, blink] of table) {
      expect([id, defaultAvatar(id)]).toEqual([
        id,
        { family: "clawling", body, eyes, claws, color },
      ]);
      expect([id, avatarVariation(id)]).toEqual([id, { gaze, blink }]);
    }
    const covered = (index: number) => new Set(table.map((row) => row[index]));
    expect(covered(1).size).toBe(4);
    expect(covered(2).size).toBe(4);
    expect(covered(3).size).toBe(3);
    expect(covered(4).size).toBe(8);
  });

  it("keeps the colour the previous character had, except orange, which is gone", () => {
    // The previous palette, in its order: the hash picked an index into it.
    const before = [
      "#58c26f",
      "#5b8dff",
      "#ff8552",
      "#a98bff",
      "#f6bd3b",
      "#ff6f9c",
      "#45bdf5",
      "#a5d955",
    ];
    let kept = 0;
    for (let i = 0; i < 100; i++) {
      const id = `colour-${i}`;
      const now = AVATAR_COLORS[defaultAvatar(id).color];
      const index = AVATAR_COLOR_NAMES.indexOf(defaultAvatar(id).color);
      if (before[index] === "#ff8552") expect(now).toBe(AVATAR_COLORS.orchid);
      else {
        expect(now).toBe(before[index]);
        kept++;
      }
    }
    expect(kept).toBeGreaterThan(70);
  });

  it("draws a bot with no picture as its Clawling, and one with its own picture as that picture", () => {
    expect(avatarFor({ id: "otto", avatarUrl: null })).toEqual({
      kind: "creature",
      choice: defaultAvatar("otto"),
      chosen: false,
    });
    const own = png();
    expect(avatarFor({ id: "otto", avatarUrl: own })).toEqual({ kind: "image", url: own });
    expect(avatarFor({ id: "otto", avatarUrl: "https://example.com/a.png" }).kind).toBe("image");
  });
});

describe("every family, part and state", () => {
  const choices = everyChoice();

  it("covers each family's whole range", () => {
    const count = (family: string) => choices.filter((c) => c.family === family).length;
    expect(count("clawling")).toBe(4 * 4 * 3 * 14);
    expect(count("shellfolk")).toBe(4 * 14);
    expect(count("lantern")).toBe(4 * 4 * 2 * 14);
  });

  it("#7506: gives no shape both an origin and a transform, which a browser would apply about it", () => {
    const both = choices.flatMap((choice) =>
      AVATAR_STATES.flatMap((state) =>
        shapes(choice, state).filter((shape) => shape.origin && shape.transform),
      ),
    );
    expect(both).toEqual([]);
  });

  it("resolves to a drawable scene, on the grid, whose motions all exist", () => {
    // Problems are collected and compared once: thousands of separate assertions are slow.
    const problems: string[] = [];
    for (const choice of choices)
      for (const state of AVATAR_STATES) {
        const where = `${encodeAvatarChoice(choice)} ${state}`;
        const scene = avatarScene(choice, state, avatarVariation("atlas"));
        const drawn = bodyOf(scene).children[0];
        if (drawn?.kind !== "group" || drawn.children.length <= 3)
          problems.push(`${where}: no creature`);
        for (const each of shapes(choice, state)) {
          if (each.motion && !AVATAR_MOTIONS[each.motion])
            problems.push(`${where}: motion ${each.motion}`);
          if (each.kind === "path" && !/^M[-\d.]+ [-\d.]+[MLQCSHVZA\d .-]*$/.test(each.d))
            problems.push(`${where}: path ${each.d}`);
          if (each.kind === "circle" && (each.cx < -6 || each.cx > 46 || each.r <= 0))
            problems.push(`${where}: circle ${each.cx} ${each.r}`);
          for (const value of Object.values(each))
            if (typeof value === "number" && !Number.isFinite(value))
              problems.push(`${where}: ${value}`);
        }
      }
    expect(problems).toEqual([]);
  });

  it("each motion loops from where it starts", () => {
    for (const [name, motion] of Object.entries(AVATAR_MOTIONS)) {
      const first = motion.frames[0]!;
      const last = motion.frames.at(-1)!;
      expect(first.at).toBe(0);
      expect(last.at).toBe(1);
      // A motion that plays once holds its end instead (the tiny desk, below).
      if (motion.once) continue;
      expect({ ...last, at: 0 }, name).toEqual(first);
    }
  });

  it("maps every presence state to a pose: failed is blocked, stopped is idle", () => {
    expect(AVATAR_STATES.map(avatarPose)).toEqual([...AVATAR_STATES]);
    expect(avatarPose("failed")).toBe("blocked");
    expect(avatarPose("stopped")).toBe("idle");
    expect(avatarPose("anything")).toBe("idle");
  });
});

describe("every creature stays inside the circle an avatar is cropped to", () => {
  it("in every state and every pose its motions reach, fitted as the renderer fits it", () => {
    // The grid is 40 units and the crop circle has radius 20 about (20, 20), the same at
    // 18, 22, 32 and 56 px and in the saved picture; a stroke kept a fixed width on screen
    // is measured at 18 px, where it is widest in grid units.
    const outside: string[] = [];
    let creatures = 0;
    for (const choice of everyChoice()) {
      // Blue stands for every colour drawn without an edge; black, for both drawn with one.
      if (choice.color !== "blue" && choice.color !== "black") continue;
      creatures += 1;
      for (const state of AVATAR_STATES) {
        const reach = sceneReach(avatarScene(choice, state, avatarVariation("atlas")));
        // A reach that isn't a number fails too: NaN is never greater than the limit.
        if (!(reach <= 19.75))
          outside.push(`${encodeAvatarChoice(choice)} ${state}: ${reach.toFixed(2)}`);
      }
    }
    expect(creatures).toBe(2 * 84);
    expect(outside).toEqual([]);
  }, 60_000);
});

describe("a creature drawn large with no round crop sits on the centre line", () => {
  const fiddler: AvatarChoice = {
    family: "clawling",
    body: "dome",
    eyes: "pair",
    claws: "fiddler",
    color: "blue",
  };
  const variation = avatarVariation("atlas");

  it("without the option, the scene is as it was", () => {
    const scene = avatarScene(fiddler, "working", variation);
    expect(avatarScene(fiddler, "working", variation, {})).toEqual(scene);
    expect(avatarScene(fiddler, "working", variation, { centred: false })).toEqual(scene);
    expect(scene).toMatchObject({ fit: 0.753, shift: [-2.842, -0.517] });
    expect("overhang" in scene).toBe(false);
  });

  it("drops only the sideways shift, and overhangs each side by it", () => {
    for (const color of ["blue", "black"] as const)
      for (const state of AVATAR_STATES) {
        const scene = avatarScene({ ...fiddler, color }, state, variation);
        const centred = avatarScene({ ...fiddler, color }, state, variation, { centred: true });
        // The same creature and the same things beside it; only where the fit puts it moves.
        const parts = (each: typeof scene) => {
          const [body, ...beside] = each.root.children as [AvatarShape & { kind: "group" }];
          const { transform: _t, origin: _o, ...rest } = body;
          const drawn = rest.children[0] as AvatarShape & { kind: "group" };
          return { ...each, root: null, body: { ...rest, children: drawn.children }, beside };
        };
        expect(parts(centred)).toEqual({
          ...parts(scene),
          shift: [0, scene.shift[1]],
          overhang: -scene.shift[0],
        });
      }
    // Kept its size, the fiddler's big claw moves out by the sideways shift it no longer takes.
    const right = (centred: boolean) => {
      const blocked = avatarScene(fiddler, "blocked", variation, { centred });
      return fittedBox(sceneOutline(blocked), blocked.fit, blocked.shift).right;
    };
    expect(right(true) - right(false)).toBeCloseTo(
      -avatarScene(fiddler, "blocked", variation).shift[0],
      2,
    );
  });

  it("#2761: measuring all poses directly keeps every edge of the full outline", () => {
    const choices = everyChoice();
    for (const family of AVATAR_FAMILIES) {
      const choice = choices.find((item) => item.family === family && item.color === "black")!;
      for (const state of AVATAR_STATES) {
        const scene = avatarScene(
          { ...choice, head: "party", face: "shades", neck: "bowtie" },
          state,
          variation,
          { centred: true },
        );
        expect(sceneBox(scene)).toEqual(fittedBox(sceneOutline(scene), scene.fit, scene.shift));
      }
    }
  });

  it("every part, in every state and pose its motions reach, stays inside the widened drawing", () => {
    // Every creature, with and without an edge, bare and in every outfit, measured on its whole
    // outline as the fit table is (`sceneOutline`): across, the drawing is the square widened by
    // the overhang on both sides; up and down, it is the square.
    const outside: string[] = [];
    let creatures = 0;
    for (const choice of everyChoice()) {
      if (choice.color !== "blue" && choice.color !== "black") continue;
      for (const head of [undefined, ...AVATAR_HEADWEAR])
        for (const face of [undefined, ...AVATAR_FACEWEAR])
          for (const neck of [undefined, ...AVATAR_NECKWEAR]) {
            const each = {
              ...choice,
              ...(head && { head }),
              ...(face && { face }),
              ...(neck && { neck }),
            } as AvatarChoice;
            creatures += 1;
            for (const state of AVATAR_STATES) {
              const scene = avatarScene(each, state, variation, { centred: true });
              const overhang = scene.overhang ?? NaN;
              const box = sceneBox(scene);
              if (
                !(box.left >= -overhang && box.right <= 40 + overhang) ||
                !(box.top >= 0 && box.bottom <= 40)
              )
                outside.push(`${JSON.stringify(each)} ${state}: ${JSON.stringify(box)}`);
            }
          }
    }
    expect(creatures).toBe(2 * 84 * 6 * 3 * 2);
    expect(outside).toEqual([]);
  }, 480_000);
});

describe("each family acts out each state as the issue says", () => {
  const clawling: AvatarChoice = {
    family: "clawling",
    body: "dome",
    eyes: "pair",
    claws: "even",
    color: "blue",
  };
  const shellfolk: AvatarChoice = { family: "shellfolk", shell: "spiral", color: "blue" };
  const lantern: AvatarChoice = {
    family: "lantern",
    body: "round",
    lure: "hook",
    eyes: "two",
    color: "sky",
  };
  const body = (choice: AvatarChoice, state: (typeof AVATAR_STATES)[number]) =>
    bodyOf(avatarScene(choice, state, avatarVariation("atlas")));

  it("Clawlings: blink at rest, lean and look up, tap at the keys, knock, droop, cheer with the ball", () => {
    expect(part(shapes(clawling, "idle"), "lid").every((lid) => lid.motion === "blink")).toBe(true);
    expect(part(shapes(clawling, "idle"), "arm").map((arm) => arm.rotate ?? 0)).toEqual([0, 0]);
    expect(body(clawling, "thinking").motion).toBe("sway");
    expect(
      part(shapes(clawling, "thinking"), "pupil").every((p) => p.kind === "circle" && p.cy < 0),
    ).toBe(true);
    // The claws hold still at the desk: the arms tap.
    expect(part(shapes(clawling, "working"), "claw").map((claw) => claw.motion)).toEqual([
      undefined,
      undefined,
    ]);
    const knocking = part(shapes(clawling, "waiting"), "arm");
    expect(knocking.map((arm) => arm.motion ?? null)).toEqual([null, "knock"]);
    expect(knocking[1]!.rotate).toBe(AVATAR_MOTIONS.knock.frames.at(-1)!.rotate);
    expect(part(shapes(clawling, "blocked"), "arm").map((arm) => arm.rotate)).toEqual([-62, 62]);
    expect(avatarScene(clawling, "blocked", avatarVariation("atlas")).muted).toBe(true);
    const cheering = part(shapes(clawling, "done"), "arm");
    expect(cheering.map((arm) => arm.motion)).toEqual(["cheer-left", "cheer-right"]);
    expect(cheering.map((arm) => arm.rotate)).toEqual(
      cheering.map((arm) => AVATAR_MOTIONS[arm.motion!].frames.at(-1)!.rotate),
    );
    expect(part(shapes(clawling, "done"), "ball")).toHaveLength(1);
    expect(part(shapes(clawling, "idle"), "ball")).toHaveLength(0);
    expect(body(clawling, "done").motion).toBe("hop");
  });

  it("Shellfolk: tilt its head, lean in to type, ask, hide with only its eyes out, hop", () => {
    expect(part(shapes(shellfolk, "thinking"), "neck")[0]!.motion).toBe("tilt");
    expect(body(shellfolk, "thinking").motion).toBeUndefined();
    expect(part(shapes(shellfolk, "working"), "neck")[0]!.motion).toBe("neck-lean");
    expect(body(shellfolk, "waiting").motion).toBe("ask");
    const hidden = shapes(shellfolk, "blocked");
    expect(part(hidden, "foot")).toHaveLength(0);
    expect(part(hidden, "head")).toHaveLength(0);
    expect(part(hidden, "opening")).toHaveLength(1);
    expect(part(hidden, "eye")).toHaveLength(2);
    expect(body(shellfolk, "done").motion).toBe("hop");
  });

  it("Lanterns: hold the lure still, sway and watch it, tap it while typing, ask, let it droop and dim, hop", () => {
    expect(part(shapes(lantern, "idle"), "lure")[0]!.motion).toBeUndefined();
    expect(part(shapes(lantern, "thinking"), "lure")[0]!.motion).toBe("lure-sway");
    expect(
      part(shapes(lantern, "thinking"), "pupil").every((p) => p.kind === "circle" && p.cx > 0.5),
    ).toBe(true);
    expect(part(shapes(lantern, "working"), "lure")[0]!.motion).toBe("antenna");
    expect(body(lantern, "waiting").motion).toBe("ask");
    const blocked = shapes(lantern, "blocked");
    expect(part(blocked, "lure")[0]!.rotate).toBe(-58);
    expect(part(blocked, "ball")[0]!.fill).not.toBe(part(shapes(lantern, "idle"), "ball")[0]!.fill);
    expect(body(lantern, "done").motion).toBe("hop");
  });

  it("drops only fine detail at small sizes, never what says the state", () => {
    for (const choice of [clawling, shellfolk, lantern])
      for (const state of AVATAR_STATES)
        for (const each of shapes(choice, state))
          if (each.fine)
            expect(["mouth", "glint", "pattern", "shine", "keystroke", "sparks"]).toContain(
              each.part,
            );
  });
});

describe("the body moves on the grid, and what is beside it keeps its own size (#3128)", () => {
  const variation = avatarVariation("atlas");
  const bare = everyChoice().filter((c) => c.color === "blue" || c.color === "black");

  it("undoes the fit, moves the body about a point on the grid, then fits the creature again", () => {
    for (const choice of bare)
      for (const state of AVATAR_STATES) {
        const scene = avatarScene(choice, state, variation);
        const [dx, dy] = scene.shift;
        const fit = (x: number, y: number) => [
          20 + dx + scene.fit * (x - 20),
          20 + dy + scene.fit * (y - 20),
        ];
        const body = bodyOf(scene);
        expect(scene.root.children[0]).toBe(body);
        const refit = body.children[0]!;
        expect(body.children).toHaveLength(1);
        // Undone and done again, the creature lands where its fit puts it, up a little at the desk.
        const lift =
          state === "working" ? { clawling: 1, shellfolk: 1, lantern: 5 }[choice.family] : 0;
        const m = (text: string) => {
          const [, tx, ty, k, ux, uy] = text
            .match(
              /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\) translate\(([-\d.]+) ([-\d.]+)\)/,
            )!
            .map(Number) as number[];
          return (x: number, y: number) => [tx! + k! * (x + ux!), ty! + k! * (y + uy!)];
        };
        const unfit = m(scene.root.transform!);
        const there = m(refit.transform!)(10, 30);
        const back = unfit(there[0]!, there[1]!);
        const [gx, gy] = fit(10, 30);
        expect(Math.abs(there[0]! - gx!)).toBeLessThan(1e-3);
        expect(Math.abs(there[1]! - (gy! - lift))).toBeLessThan(1e-3);
        expect(Math.abs(back[0]! - 10)).toBeLessThan(1e-3);
        expect(Math.abs(back[1]! - (30 - lift / scene.fit))).toBeLessThan(1e-3);
      }
  });

  it("puts each state's own things beside the body, and nothing else", () => {
    for (const choice of bare)
      for (const state of AVATAR_STATES) {
        const beside = besideOf(avatarScene(choice, state, variation)).map((each) => each.part);
        expect(beside).toEqual(
          state === "working"
            ? ["desk"]
            : state === "waiting"
              ? ["question"]
              : state === "done"
                ? ["sparks"]
                : [],
        );
        const after = besideOf(avatarScene(choice, state, variation, { from: "working" }));
        expect(after.map((each) => each.part)).toEqual(
          state === "working" ? ["desk"] : ["desk", ...beside],
        );
      }
  });
});

describe("a working bot sits at a tiny desk (#3128)", () => {
  const variation = avatarVariation("atlas");
  const bare = everyChoice().filter((c) => c.color === "blue" || c.color === "black");
  const all = (shape: AvatarShape) => {
    const out: AvatarShape[] = [];
    walk(shape, (each) => out.push(each));
    return out;
  };
  const deskOf = (scene: ReturnType<typeof avatarScene>) => part(besideOf(scene), "desk");

  it("sets a laptop down in front of every working creature as it types, lit by its screen", () => {
    const problems: string[] = [];
    for (const choice of bare) {
      const where = encodeAvatarChoice(choice);
      const scene = avatarScene(choice, "working", variation);
      if (bodyOf(scene).motion !== "typing") problems.push(`${where}: no typing body`);
      const [desk] = deskOf(scene);
      if (desk?.motion !== "set-down") problems.push(`${where}: not set down`);
      const shapes = all(desk!);
      const motions = (name: string) => part(shapes, name).map((each) => each.motion);
      if (motions("lid")[0] !== "hinge") problems.push(`${where}: lid not opened`);
      const light = part(shapes, "screen-light")[0];
      if (light?.motion !== "screen-glow" || light.gradient?.id !== "light")
        problems.push(`${where}: no light`);
      const marks = part(shapes, "keystroke")[0];
      if (
        marks?.kind !== "group" ||
        !marks.fine ||
        marks.children.some((m) => m.motion !== "clack")
      )
        problems.push(`${where}: keystroke marks`);
    }
    expect(problems).toEqual([]);
  });

  it("types with each family's own parts: arms tap, a neck leans, a lure sways, eyes read", () => {
    const working = (choice: AvatarChoice) => all(avatarScene(choice, "working", variation).root);
    for (const choice of bare) {
      const shapes = working(choice);
      expect(part(shapes, "pupil").every((p) => p.motion === "reading")).toBe(true);
      if (choice.family === "clawling")
        expect(part(shapes, "arm").map((arm) => arm.motion)).toEqual([
          "patter-left",
          "patter-right",
        ]);
      if (choice.family === "shellfolk")
        expect(part(shapes, "neck").map((neck) => neck.motion)).toEqual(["neck-lean"]);
      if (choice.family === "lantern")
        expect(part(shapes, "lure").map((lure) => lure.motion)).toEqual(["antenna"]);
    }
  });

  it("starts each bot's loop at its own point, every part of one bot together", () => {
    const loop = AVATAR_MOTIONS.typing.duration;
    const start = (id: string) => {
      const scene = avatarScene(defaultAvatar(id), "working", avatarVariation(id));
      const shapes = all(scene.root);
      const body = bodyOf(scene).delay!;
      expect(body).toBeLessThanOrEqual(0);
      expect(body).toBeGreaterThan(-loop);
      // The right claw a beat ahead of the left, the second mark a beat after the first.
      expect(part(shapes, "arm").map((arm) => arm.delay)).toEqual([body, body - 190]);
      expect(part(shapes, "screen-light")[0]!.delay).toBe(body);
      const marks = part(shapes, "keystroke")[0]!;
      expect(marks.kind === "group" && marks.children.map((m) => m.delay)).toEqual([
        body,
        body + 230,
      ]);
      return body;
    };
    expect(new Set(["Otto", "Pip", "Ada", "Lark", "Fern"].map(start)).size).toBeGreaterThan(2);
  });

  it("holds a still pose without motion: laptop open, hands on the keys, eyes on the screen, no marks", () => {
    for (const choice of bare) {
      const scene = avatarScene(choice, "working", variation);
      const shapes = all(scene.root);
      const desk = all(deskOf(scene)[0]!);
      for (const each of [desk[0]!, ...part(desk, "lid")]) {
        expect(each.opacity).toBeUndefined();
        expect(each.rotate).toBeUndefined();
      }
      const marks = part(desk, "keystroke")[0] as AvatarShape & { kind: "group" };
      expect(marks.children.every((mark) => mark.opacity === 0)).toBe(true);
      expect(part(shapes, "pupil").every((p) => p.kind === "circle" && p.cy > 0)).toBe(true);
      for (const arm of part(shapes, "arm"))
        expect(arm.rotate).toBe(AVATAR_MOTIONS[arm.motion!].frames[0]!.rotate);
    }
  });

  it("sets down and opens once, and shuts and puts the laptop away once as working ends, then the next pose starts", () => {
    for (const name of ["set-down", "hinge", "stow", "shut"] as const)
      expect(AVATAR_MOTIONS[name].once).toBe(true);
    expect(AVATAR_MOTIONS["set-down"].frames.at(-1)).toMatchObject({ at: 1, scale: 1 });
    expect(AVATAR_MOTIONS.hinge.frames.at(-1)).toMatchObject({ at: 1, scale: [1, 1] });
    expect(AVATAR_MOTIONS.stow.frames.at(-1)!.opacity).toBe(0);
    expect(AVATAR_MOTIONS.shut.frames.at(-1)!.scale).toEqual([1, 0.08]);
    for (const choice of bare)
      for (const state of AVATAR_STATES) {
        if (state === "working") continue;
        const after = avatarScene(choice, state, variation, { from: "working" });
        const desk = all(deskOf(after)[0]!);
        // Gone once put away, which is also what reduced motion shows.
        expect([desk[0]!.motion, desk[0]!.opacity]).toEqual(["stow", 0]);
        expect(part(desk, "lid")[0]!.motion).toBe("shut");
        expect(part(desk, "screen-light").length + part(desk, "keystroke").length).toBe(0);
        const body = bodyOf(after);
        if (body.motion) expect(body.delay).toBe(110);
        expect(deskOf(avatarScene(choice, state, variation, { from: "thinking" }))).toEqual([]);
      }
  });

  it("gives every bot the same laptop in the same place, whatever its fit", () => {
    const desks = new Set(
      bare.map((choice) => JSON.stringify(deskOf(avatarScene(choice, "working", variation)))),
    );
    expect(desks.size).toBe(1);
  });
});

describe("a bot that needs you asks, and a bot that is done hops (#3128)", () => {
  const variation = avatarVariation("atlas");
  const bare = everyChoice().filter((c) => c.color === "blue" || c.color === "black");

  it("asks once and holds: a question pops up from its tail and stays, and the eyes look at it", () => {
    for (const name of ["ask", "knock", "hello"] as const)
      expect(AVATAR_MOTIONS[name].once).toBe(true);
    for (const choice of bare) {
      const scene = avatarScene(choice, "waiting", variation);
      const [question] = part(besideOf(scene), "question");
      // Up with reduced motion too: its still pose is the end of its pop.
      expect(question).toMatchObject({ motion: "hello", delay: 110 });
      expect(question!.opacity).toBeUndefined();
      expect(question!.fine).toBeUndefined();
      const look = choice.family === "lantern" ? -1 : 1;
      for (const pupil of part(all(scene.root), "pupil"))
        expect(pupil.kind === "circle" && Math.sign(pupil.cx)).toBe(look);
    }
  });

  it("hops once and settles, with sparks that burst once and are gone", () => {
    for (const name of ["hop", "tip", "cheer-left", "cheer-right", "spark"] as const)
      expect(AVATAR_MOTIONS[name].once).toBe(true);
    for (const choice of bare) {
      const scene = avatarScene(choice, "done", variation);
      expect(bodyOf(scene).motion).toBe("hop");
      const [sparks] = part(besideOf(scene), "sparks");
      // Hidden with reduced motion, and below the size where they would read as noise.
      expect(sparks).toMatchObject({ motion: "spark", delay: 200, opacity: 0, fine: true });
    }
  });

  function all(shape: AvatarShape) {
    const out: AvatarShape[] = [];
    walk(shape, (each) => out.push(each));
    return out;
  }
});

describe("the palette guard", () => {
  it("flags a red lobster and an orange crab", () => {
    for (const hex of ["#d8402b", "#e5322d", "#f74c00", "#ff8552", "#ff7a1a"])
      expect(isGuardedColor(hex)).toBe(true);
  });

  it("holds for every colour a creature is drawn in", () => {
    for (const hex of Object.values(AVATAR_COLORS)) expect(isGuardedColor(hex)).toBe(false);
    const paints = new Set<string>();
    for (const choice of everyChoice())
      for (const state of AVATAR_STATES) {
        const { root } = avatarScene(choice, state, avatarVariation("atlas"));
        // The amber question beside a waiting bot is not the creature.
        const children = root.children.filter((each) => each.part !== "question");
        walk({ ...root, children }, (each) => {
          for (const paint of [each.fill, each.stroke])
            if (paint?.startsWith("#")) paints.add(paint);
        });
      }
    expect(paints.size).toBeGreaterThan(8);
    expect([...paints].filter(isGuardedColor)).toEqual([]);
  });
});

describe("the choice as kept with the bot", () => {
  it("round-trips every choice through its text form", () => {
    for (const choice of everyChoice())
      expect(decodeAvatarChoice(encodeAvatarChoice(choice))).toEqual(choice);
    expect(encodeAvatarChoice({ family: "shellfolk", shell: "turret", color: "pink" })).toBe(
      "v=1&family=shellfolk&shell=turret&color=pink",
    );
  });

  it("refuses anything unknown, missing or extra", () => {
    expect(decodeAvatarChoice("v=2&family=shellfolk&shell=turret&color=pink")).toBeNull();
    expect(decodeAvatarChoice("v=1&family=shellfolk&shell=turret&color=red")).toBeNull();
    expect(parseAvatarChoice({ family: "shellfolk", color: "pink" })).toBeNull();
    expect(
      parseAvatarChoice({ family: "shellfolk", shell: "turret", color: "pink", claws: "even" }),
    ).toBeNull();
    expect(parseAvatarChoice({ family: "lobster", color: "pink" })).toBeNull();
    expect(
      parseAvatarChoice({
        family: "lantern",
        body: "box",
        lure: "reach",
        eyes: "one",
        color: "lime",
      }),
    ).toEqual({
      family: "lantern",
      body: "box",
      lure: "reach",
      eyes: "one",
      color: "lime",
    });
  });

  it("writes the choice into a PNG that stays valid, and reads it back", () => {
    const choice: AvatarChoice = {
      family: "lantern",
      body: "bell",
      lure: "wave",
      eyes: "one",
      color: "lime",
    };
    const plain = png();
    expect(choiceFromPicture(plain)).toBeNull();
    const kept = pictureWithChoice(plain, choice)!;
    expect(kept.startsWith("data:image/png;base64,")).toBe(true);
    expect(chunks(plain).every((c) => c.ok)).toBe(true);
    expect(chunks(kept).map((c) => c.type)).toEqual(["IHDR", "tEXt", "IDAT", "IEND"]);
    expect(chunks(kept).every((c) => c.ok)).toBe(true);
    expect(choiceFromPicture(kept)).toEqual(choice);
    expect(avatarFor({ id: "otto", avatarUrl: kept })).toEqual({
      kind: "creature",
      choice,
      chosen: true,
    });
    // A new choice replaces the old one rather than adding a second.
    const again = pictureWithChoice(kept, { family: "shellfolk", shell: "dome", color: "green" })!;
    expect(chunks(again).filter((c) => c.type === "tEXt")).toHaveLength(1);
    expect(choiceFromPicture(again)).toEqual({
      family: "shellfolk",
      shell: "dome",
      color: "green",
    });
    expect(pictureWithChoice("data:image/jpeg;base64,AAAA", choice)).toBeNull();
    expect(choiceFromPicture("data:image/png;base64,not-a-png")).toBeNull();
  });
});

// A PNG built here, chunk by chunk, so each malformation can be made on purpose.
type RawChunk = { type: string; data: number[]; crc?: number; length?: number };

function base64(bytes: number[]): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63]! : "=";
    out += i + 2 < bytes.length ? B64[n & 63]! : "=";
  }
  return out;
}

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

function chunkBytes({ type, data, crc: forced, length }: RawChunk): number[] {
  const body = [...ascii(type), ...data];
  return [...be32(length ?? data.length), ...body, ...be32(forced ?? crc(body))];
}

/** The 2×2 PNG's own chunks, read from it. */
function baseChunks(): RawChunk[] {
  const bytes = bytesOf(PNG);
  const out: RawChunk[] = [];
  for (let at = 8; at < bytes.length;) {
    const length =
      (bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!;
    out.push({
      type: String.fromCharCode(...bytes.slice(at + 4, at + 8)),
      data: bytes.slice(at + 8, at + 8 + length),
    });
    at += 12 + length;
  }
  return out;
}

function build(chunks: RawChunk[], trailing: number[] = []): string {
  const bytes = [137, 80, 78, 71, 13, 10, 26, 10, ...chunks.flatMap(chunkBytes), ...trailing];
  return `data:image/png;base64,${base64(bytes)}`;
}

const text = (value: string, keyword = "clawtrate-avatar"): RawChunk => ({
  type: "tEXt",
  data: [...ascii(keyword), 0, ...ascii(value)],
});
const CHOICE = "v=1&family=shellfolk&shell=dome&color=green";
/** The base chunks with extra ones after IHDR. */
const withAfterHeader = (...extra: RawChunk[]) => {
  const [head, ...rest] = baseChunks();
  return [head!, ...extra, ...rest];
};

describe("reading a picture from the gateway", () => {
  it("tells a plain picture, a creature picture and an invalid one apart", () => {
    expect(readPicture(build(baseChunks()))).toEqual({ kind: "plain" });
    expect(readPicture(build(withAfterHeader(text(CHOICE))))).toEqual({
      kind: "creature",
      choice: { family: "shellfolk", shell: "dome", color: "green" },
    });
    expect(readPicture("data:image/png;base64,not-a-png")).toEqual({ kind: "invalid" });
  });

  it("refuses a picture over the shared limit before decoding it", () => {
    const long = build(withAfterHeader({ type: "tEXt", data: new Array(24_600).fill(65) }));
    expect(long.length).toBeGreaterThan(MAX_PICTURE_CHARS);
    expect(readPicture(long)).toEqual({ kind: "invalid" });
    expect(isKeepablePicture(long)).toBe(false);
  });

  it("takes only canonical base64", () => {
    // A picture whose base64 ends in padding, so dropping it and its pad bits can be tried.
    let good = build(baseChunks());
    for (let extra = 0; !good.endsWith("="); extra++)
      good = build(withAfterHeader({ type: "teXt", data: new Array(extra).fill(65) }));
    const body = good.slice("data:image/png;base64,".length);
    expect(readPicture(good).kind).toBe("plain");
    // Padding dropped, a space, the wrong alphabet, and pad bits that are not zero.
    expect(readPicture(good.replace(/=+$/, "")).kind).toBe("invalid");
    expect(readPicture(`data:image/png;base64, ${body}`).kind).toBe("invalid");
    // The URL-safe alphabet: the 2×2 PNG with one "/" written as "_". A decoder that took the
    // URL-safe alphabet would read the very same bytes, so only the alphabet check refuses it.
    expect(PNG.slice("data:image/png;base64,".length)).toContain("/");
    const urlSafe = PNG.replace(/(base64,[^/]*)\//, "$1_");
    expect(urlSafe).not.toBe(PNG);
    expect(readPicture(PNG).kind).toBe("plain");
    expect(readPicture(urlSafe).kind).toBe("invalid");
    const last = body.replace(/=+$/, "").at(-1)!;
    const bumped = B64[B64.indexOf(last) + 1]!;
    expect(
      readPicture(good.replace(new RegExp(`${last.replace(/[+/]/, "\\$&")}(=+)$`), `${bumped}$1`))
        .kind,
    ).toBe("invalid");
  });

  it("refuses PNGs that are not well formed", () => {
    const [ihdr, idat, iend] = baseChunks() as [RawChunk, RawChunk, RawChunk];
    const header = (width: number, height: number, depth = 8, colour = 2) => ({
      type: "IHDR",
      data: [...be32(width), ...be32(height), depth, colour, 0, 0, 0],
    });
    const cases: Record<string, string> = {
      "a wrong CRC": build([ihdr, { ...idat, crc: 1 }, iend]),
      "a length past the end": build([ihdr, { ...idat, length: 9_999 }, iend]),
      "IHDR not first": build([idat, ihdr, iend]),
      "two IHDR": build([ihdr, ihdr, idat, iend]),
      "a short IHDR": build([{ type: "IHDR", data: ihdr.data.slice(0, 12) }, idat, iend]),
      "a zero width": build([header(0, 2), idat, iend]),
      "a side over 8192": build([header(8193, 2), idat, iend]),
      "an unsupported bit depth": build([header(2, 2, 3), idat, iend]),
      "no IDAT": build([ihdr, iend]),
      "IDAT split by another chunk": build([ihdr, idat, text("x", "Comment"), idat, iend]),
      "no IEND": build([ihdr, idat]),
      "IEND with data": build([ihdr, idat, { type: "IEND", data: [1] }]),
      "bytes after IEND": build([ihdr, idat, iend], [0]),
      "an unknown critical chunk": build([ihdr, { type: "ABCD", data: [] }, idat, iend]),
      "a type byte that is not a letter": build([ihdr, { type: "ab1d", data: [] }, idat, iend]),
      "the reserved bit set": build([ihdr, { type: "abcd", data: [] }, idat, iend]),
      "a palette after the image data": build([
        ihdr,
        idat,
        { type: "PLTE", data: [0, 0, 0] },
        iend,
      ]),
      "more than 128 chunks": build([
        ihdr,
        ...new Array(130).fill({ type: "teXt", data: [] }),
        idat,
        iend,
      ]),
    };
    for (const [name, url] of Object.entries(cases))
      expect([name, readPicture(url).kind]).toEqual([name, "invalid"]);
    // An ancillary chunk the reader doesn't know, before or after the image data, is fine.
    expect(
      readPicture(
        build([
          ihdr,
          { type: "teXt", data: [] },
          idat,
          { type: "tIME", data: [0, 0, 0, 0, 0, 0, 0] },
          iend,
        ]),
      ).kind,
    ).toBe("plain");
  });

  it("reads a choice only from Clawtrate's exact keyword, once, as at most 200 ASCII bytes", () => {
    expect(readPicture(build(withAfterHeader(text(CHOICE, "clawtrate-avatarX")))).kind).toBe(
      "plain",
    );
    expect(readPicture(build(withAfterHeader(text(CHOICE, "clawtrate-avata")))).kind).toBe("plain");
    expect(readPicture(build(withAfterHeader(text(CHOICE), text(CHOICE)))).kind).toBe("invalid");
    expect(readPicture(build(withAfterHeader(text(`${CHOICE}${"&".repeat(200)}`)))).kind).toBe(
      "invalid",
    );
    expect(
      readPicture(
        build(
          withAfterHeader({
            type: "tEXt",
            data: [...ascii("clawtrate-avatar"), 0, ...ascii(CHOICE), 0xe9],
          }),
        ),
      ).kind,
    ).toBe("invalid");
    expect(readPicture(build(withAfterHeader(text("v=1&family=lobster&color=red")))).kind).toBe(
      "invalid",
    );
    // A valid choice in a file that breaks later is still refused: the whole file is checked first.
    const [ihdr, idat] = baseChunks() as [RawChunk, RawChunk];
    expect(readPicture(build([ihdr, text(CHOICE), idat]))).toEqual({ kind: "invalid" });
  });

  it("draws an invalid picture as the bot's Clawling, and keeps a valid plain one", () => {
    const broken = build(baseChunks(), [0]);
    expect(avatarFor({ id: "otto", avatarUrl: broken })).toEqual({
      kind: "creature",
      choice: defaultAvatar("otto"),
      chosen: false,
    });
    const plain = build(baseChunks());
    expect(avatarFor({ id: "otto", avatarUrl: plain })).toEqual({ kind: "image", url: plain });
    expect(avatarFor({ id: "otto", avatarUrl: "data:image/jpeg;base64,/9j/" })).toEqual({
      kind: "image",
      url: "data:image/jpeg;base64,/9j/",
    });
  });

  it("writes nothing that would be over the limit, and replaces a choice already there", () => {
    const near = build(withAfterHeader({ type: "teXt", data: new Array(24_400).fill(65) }));
    expect(near.length).toBeLessThanOrEqual(MAX_PICTURE_CHARS);
    expect(
      pictureWithChoice(near, {
        family: "lantern",
        body: "box",
        lure: "reach",
        eyes: "one",
        color: "lime",
      }),
    ).toBeNull();
    const once = pictureWithChoice(build(withAfterHeader(text(CHOICE))), {
      family: "clawling",
      body: "dome",
      eyes: "pair",
      claws: "even",
      color: "blue",
    })!;
    expect(chunks(once).filter((c) => c.type === "tEXt")).toHaveLength(1);
    expect(choiceFromPicture(once)?.family).toBe("clawling");
    expect(
      pictureWithChoice(build(baseChunks(), [0]), {
        family: "shellfolk",
        shell: "dome",
        color: "green",
      }),
    ).toBeNull();
  });
});

describe("parsing a choice from untrusted input", () => {
  it("takes only own fields, exactly the family's, with no duplicates", () => {
    const inherited = Object.create({ shell: "dome" }) as Record<string, string>;
    Object.assign(inherited, { family: "shellfolk", color: "green" });
    expect(parseAvatarChoice(inherited)).toBeNull();
    // The right number of own fields, but the part itself only inherited.
    const borrowed = Object.create({ shell: "dome" }) as Record<string, string>;
    Object.assign(borrowed, { family: "shellfolk", color: "green", note: "x" });
    expect(parseAvatarChoice(borrowed)).toBeNull();
    expect(
      parseAvatarChoice({ family: "shellfolk", shell: "dome", color: "green", toString: "x" }),
    ).toBeNull();
    expect(
      parseAvatarChoice({ family: "shellfolk", constructor: "dome", color: "green" }),
    ).toBeNull();
    expect(
      parseAvatarChoice(JSON.parse('{"family":"shellfolk","__proto__":"dome","color":"green"}')),
    ).toBeNull();
    expect(
      decodeAvatarChoice("v=1&family=shellfolk&shell=dome&shell=spiral&color=green"),
    ).toBeNull();
    expect(decodeAvatarChoice("v=1&family=shellfolk&constructor=dome&color=green")).toBeNull();
    expect(decodeAvatarChoice("v=1&family=shellfolk&shell=dome&color=green")).toEqual({
      family: "shellfolk",
      shell: "dome",
      color: "green",
    });
  });
});

describe("the PNG rules the reader enforces (fix round 2)", () => {
  const [ihdr, idat, iend] = baseChunks() as [RawChunk, RawChunk, RawChunk];
  const header = (depth: number, colour: number): RawChunk => ({
    type: "IHDR",
    data: [...be32(2), ...be32(2), depth, colour, 0, 0, 0],
  });
  const palette = (entries: number): RawChunk => ({
    type: "PLTE",
    data: new Array(entries * 3).fill(0),
  });
  const gama: RawChunk = { type: "gAMA", data: be32(45455) };
  const kind = (chunks: RawChunk[]) => readPicture(build(chunks)).kind;

  it("checks palettes against the image's colour type and depth", () => {
    expect(kind([header(8, 3), palette(4), idat, iend])).toBe("plain");
    expect(kind([header(8, 3), idat, iend])).toBe("invalid"); // indexed with no palette
    expect(kind([header(8, 0), palette(2), idat, iend])).toBe("invalid"); // greyscale with a palette
    expect(kind([header(8, 4), palette(2), idat, iend])).toBe("invalid"); // greyscale and alpha
    expect(kind([header(8, 2), palette(257), idat, iend])).toBe("invalid"); // over 256 entries
    expect(kind([header(1, 3), palette(3), idat, iend])).toBe("invalid"); // more than 2 ** 1
    expect(kind([header(1, 3), palette(2), idat, iend])).toBe("plain");
    expect(kind([header(8, 2), palette(2), idat, iend])).toBe("plain"); // a suggested palette
  });

  it("keeps the known ancillary chunks in the specification's order", () => {
    expect(kind([ihdr, gama, idat, iend])).toBe("plain");
    expect(kind([ihdr, idat, gama, iend])).toBe("invalid"); // gAMA after the image data
    expect(kind([header(8, 3), palette(4), gama, idat, iend])).toBe("invalid"); // after PLTE
    expect(kind([ihdr, idat, { type: "pHYs", data: new Array(9).fill(0) }, iend])).toBe("invalid");
    expect(kind([header(8, 3), { type: "tRNS", data: [0] }, palette(4), idat, iend])).toBe(
      "invalid",
    );
    expect(kind([header(8, 3), palette(4), { type: "tRNS", data: [0] }, idat, iend])).toBe("plain");
    // In a truecolour image too: no palette after tRNS or bKGD, and no histogram without a palette.
    const six = [0, 0, 0, 0, 0, 0];
    expect(kind([header(8, 2), { type: "tRNS", data: six }, palette(2), idat, iend])).toBe(
      "invalid",
    );
    expect(kind([header(8, 2), { type: "bKGD", data: six }, palette(2), idat, iend])).toBe(
      "invalid",
    );
    expect(kind([header(8, 2), { type: "hIST", data: [0, 0] }, idat, iend])).toBe("invalid");
    expect(kind([header(8, 2), palette(2), { type: "hIST", data: [0, 0, 0, 0] }, idat, iend])).toBe(
      "plain",
    );
    expect(kind([header(8, 2), { type: "tRNS", data: six }, idat, iend])).toBe("plain");
  });

  it("needs image data that starts with a zlib header PNG allows, across empty IDAT chunks", () => {
    const empty: RawChunk = { type: "IDAT", data: [] };
    const zlib = idat.data;
    expect(kind([ihdr, empty, idat, empty, iend])).toBe("plain");
    // Split so the header's two bytes land in different chunks.
    expect(
      kind([
        ihdr,
        { type: "IDAT", data: zlib.slice(0, 1) },
        { type: "IDAT", data: zlib.slice(1) },
        iend,
      ]),
    ).toBe("plain");
    expect(kind([ihdr, empty, iend])).toBe("invalid"); // an empty run
    expect(kind([ihdr, withAfterHeader(text(CHOICE))[1]!, empty, iend])).toBe("invalid"); // marked, empty run
    const bad = (cmf: number, flg: number) =>
      kind([ihdr, { type: "IDAT", data: [cmf, flg, ...zlib.slice(2)] }, iend]);
    expect(bad(zlib[0]!, zlib[1]!)).toBe("plain");
    expect(bad(0x79, 0x18)).toBe("invalid"); // CM 9, not deflate; its check bits are right
    expect(bad(0x88, 0x1c)).toBe("invalid"); // CINFO 8, a window too large
    expect(bad(0x78, 0x9d)).toBe("invalid"); // check bits wrong
    expect(bad(0x78, 0xbb)).toBe("invalid"); // a preset dictionary
  });

  it("takes the PNG prefix in any case, the same way for reading and for drawing", () => {
    const url = build(withAfterHeader(text(CHOICE)));
    const upper = url.replace("data:image/png;base64,", "DATA:IMAGE/PNG;BASE64,");
    expect(readPicture(upper).kind).toBe("creature");
    expect(avatarFor({ id: "otto", avatarUrl: upper }).kind).toBe("creature");
    const broken = build(baseChunks(), [0]).replace("data:image/png", "data:image/PNG");
    expect(avatarFor({ id: "otto", avatarUrl: broken })).toMatchObject({
      kind: "creature",
      chosen: false,
    });
  });

  it("writes no choice into a picture that already has as many chunks as the reader takes", () => {
    const full = build([ihdr, ...new Array(125).fill({ type: "teXt", data: [] }), idat, iend]);
    expect(readPicture(full).kind).toBe("plain");
    expect(
      pictureWithChoice(full, { family: "shellfolk", shell: "dome", color: "green" }),
    ).toBeNull();
    const roomy = build([ihdr, ...new Array(124).fill({ type: "teXt", data: [] }), idat, iend]);
    expect(
      readPicture(pictureWithChoice(roomy, { family: "shellfolk", shell: "dome", color: "green" })!)
        .kind,
    ).toBe("creature");
  });
});

// Version 2: what a Claw wears (docs/design/avatar-studio.md, section 5).

const LANTERN: AvatarChoice = {
  family: "lantern",
  body: "bell",
  lure: "wave",
  eyes: "one",
  color: "lime",
};
const V2 =
  "v=2&family=lantern&body=bell&lure=wave&eyes=one&color=lime&head=crown&face=shades&neck=bowtie&trim=sky";
const V2_BASE = "v=2&family=shellfolk&shell=dome&color=green";

describe("the choice's version 2 text form", () => {
  it("writes a Claw wearing nothing as version 1, unchanged, and one wearing anything as version 2 with its trim", () => {
    expect(AVATAR_CHOICE_VERSION).toBe(2);
    expect(encodeAvatarChoice(LANTERN)).toBe(
      "v=1&family=lantern&body=bell&lure=wave&eyes=one&color=lime",
    );
    expect(encodeAvatarChoice({ ...LANTERN, trim: "sky" })).toBe(encodeAvatarChoice(LANTERN));
    expect(
      encodeAvatarChoice({
        ...LANTERN,
        neck: "bowtie",
        face: "shades",
        head: "crown",
        trim: "sky",
      }),
    ).toBe(V2);
    // Without a trim it writes the default one, never the body's colour.
    expect(encodeAvatarChoice({ ...LANTERN, head: "beret" })).toBe(
      "v=2&family=lantern&body=bell&lure=wave&eyes=one&color=lime&head=beret&trim=violet",
    );
    // A crown alone is gold whatever the trim, so it always writes the default one.
    expect(encodeAvatarChoice({ ...LANTERN, head: "crown", trim: "sky" })).toBe(
      "v=2&family=lantern&body=bell&lure=wave&eyes=one&color=lime&head=crown&trim=violet",
    );
  });

  it("round-trips every choice in every outfit, the longest in 123 bytes", () => {
    let longest = 0;
    const problems: string[] = [];
    for (const base of everyChoice())
      for (const head of [undefined, ...AVATAR_HEADWEAR])
        for (const face of [undefined, ...AVATAR_FACEWEAR])
          for (const neck of [undefined, ...AVATAR_NECKWEAR]) {
            if (!head && !face && !neck) continue;
            const choice = {
              ...base,
              ...(head && { head }),
              ...(face && { face }),
              ...(neck && { neck }),
            };
            const text = encodeAvatarChoice(choice as AvatarChoice);
            longest = Math.max(longest, text.length);
            const back = decodeAvatarChoice(text);
            if (!text.startsWith("v=2&") || !back?.trim || encodeAvatarChoice(back) !== text)
              problems.push(text);
            if (
              JSON.stringify({ ...back, trim: undefined }) !==
              JSON.stringify({ ...choice, trim: undefined })
            )
              problems.push(`${text}: ${JSON.stringify(back)}`);
          }
    expect(problems).toEqual([]);
    // The longest takes a trim in its body's own colour; a default trim never is.
    const widest = encodeAvatarChoice({
      family: "clawling",
      body: "round",
      eyes: "splayed",
      claws: "fiddler",
      color: "orchid",
      head: "headphones",
      face: "glasses",
      neck: "bowtie",
      trim: "orchid",
    });
    expect([longest, widest.length]).toEqual([122, 123]);
    expect(decodeAvatarChoice(widest)?.trim).toBe("orchid");
  });

  it("reads version 2 only by its exact grammar", () => {
    expect(decodeAvatarChoice(`${V2_BASE}&head=beret&trim=pink`)).toEqual({
      family: "shellfolk",
      shell: "dome",
      color: "green",
      head: "beret",
      trim: "pink",
    });
    for (const text of [
      `${V2_BASE}&trim=pink`, // nothing worn
      `${V2_BASE}&head=beret`, // no trim
      `${V2_BASE}&head=beret&head=beanie&trim=pink`, // a repeat
      `${V2_BASE}&head=beret&trim=pink&trim=pink`,
      `${V2_BASE}&face=glasses&head=beret&trim=pink`, // out of order
      "v=2&family=shellfolk&color=green&shell=dome&head=beret&trim=pink",
      `${V2_BASE}&head=beret&hat=beret&trim=pink`, // an extra key
      `${V2_BASE}&head=beret&trim=pink&__proto__=x`,
      `${V2_BASE}&head=&trim=pink`, // empty
      `${V2_BASE}&head=none&trim=pink`,
      `${V2_BASE}&head=null&trim=pink`,
      `${V2_BASE}&head=beret&trim=red`, // outside the palette
      `${V2_BASE}&head=Beret&trim=pink`, // other case
      `${V2_BASE}&head=beret &trim=pink`, // whitespace
      `${V2_BASE}&head=beret&trim=pink\n`,
      `${V2_BASE}&head=ber%65t&trim=pink`, // an escape
      `${V2_BASE}&head=béret&trim=pink`, // not ASCII
      `${V2_BASE}&neck=tie&trim=pink`,
      `${V2_BASE}&head=glasses&trim=pink`, // the wrong slot
      `${V2_BASE}&head=crown&trim=pink`, // a crown alone takes only the default trim
      "v=3&family=shellfolk&shell=dome&color=green&head=beret&trim=pink", // a version it doesn't know
      `${V2_BASE}&head=beret&trim=pink`.padEnd(201, "x"),
    ])
      expect(decodeAvatarChoice(text), text).toBeNull();
    expect(decodeAvatarChoice(`${V2_BASE}&head=crown&trim=violet`)).not.toBeNull();
    // Version 1 keeps #300's rules: nothing worn, nothing else.
    expect(decodeAvatarChoice("v=1&family=shellfolk&shell=dome&color=green&head=beret")).toBeNull();
    expect(
      decodeAvatarChoice("v=1&family=shellfolk&shell=dome&color=green&head=beret&trim=pink"),
    ).toBeNull();
  });

  it("takes accessories from untrusted input only as own fields from their lists, with something worn", () => {
    const base = { family: "shellfolk", shell: "dome", color: "green" };
    expect(parseAvatarChoice({ ...base, face: "glasses" })).toEqual({ ...base, face: "glasses" });
    expect(parseAvatarChoice({ ...base, neck: "bowtie", trim: "sky" })).toEqual({
      ...base,
      neck: "bowtie",
      trim: "sky",
    });
    for (const input of [
      { ...base, trim: "sky" }, // a lone trim
      { ...base, head: "none" },
      { ...base, head: null },
      { ...base, head: "glasses" },
      { ...base, face: "monocle" },
      { ...base, head: "beret", trim: "red" },
      { ...base, head: "beret", trim: null },
      { ...base, head: ["beret"] },
      { ...base, head: "beret", hat: "beret" },
    ])
      expect(parseAvatarChoice(input), JSON.stringify(input)).toBeNull();
    const inherited = Object.assign(Object.create({ head: "beret" }) as object, base);
    expect(parseAvatarChoice(inherited)).toBeNull();
    expect(
      parseAvatarChoice(
        JSON.parse(
          '{"family":"shellfolk","shell":"dome","color":"green","__proto__":"x","head":"beret"}',
        ),
      ),
    ).toBeNull();
  });
});

describe("the two keywords in a picture", () => {
  const worn: AvatarChoice = {
    ...LANTERN,
    head: "crown",
    face: "shades",
    neck: "bowtie",
    trim: "sky",
  };
  const tags = (url: string) => chunks(url).flatMap((c, i) => (c.type === "tEXt" ? [i] : []));
  const v1 = text(CHOICE);
  const v2 = text(`${V2_BASE}&head=beret&trim=pink`, AVATAR_PNG_KEYWORD_V2);

  it("F-521: writes nothing worn under the first keyword, byte for byte as before, which older builds read", () => {
    const kept = pictureWithChoice(png(), LANTERN)!;
    const bytes = bytesOf(kept);
    const expected = [...ascii(AVATAR_PNG_KEYWORD), 0, ...ascii(encodeAvatarChoice(LANTERN))];
    const at = 8 + 25; // after the signature and IHDR
    expect(bytes.slice(at + 8, at + 8 + expected.length)).toEqual(expected);
    expect(readPicture300(kept)).toEqual({ kind: "creature", choice: LANTERN });
    expect(readPicture(kept)).toEqual({ kind: "creature", choice: LANTERN });
  });

  it("F-521: writes what is worn under the second keyword, which older builds show as a plain picture", () => {
    const kept = pictureWithChoice(png(), worn)!;
    expect(chunks(kept).map((c) => c.type)).toEqual(["IHDR", "tEXt", "IDAT", "IEND"]);
    expect(chunks(kept).every((c) => c.ok)).toBe(true);
    const bytes = bytesOf(kept);
    expect(String.fromCharCode(...bytes.slice(41, 41 + AVATAR_PNG_KEYWORD_V2.length + 1))).toBe(
      `${AVATAR_PNG_KEYWORD_V2}\0`,
    );
    expect(readPicture(kept)).toEqual({ kind: "creature", choice: worn });
    expect(avatarFor({ id: "otto", avatarUrl: kept })).toEqual({
      kind: "creature",
      choice: worn,
      chosen: true,
    });
    // An older Clawtrate sees no tag it knows, and shows the still picture rather than an invalid one.
    expect(readPicture300(kept)).toEqual({ kind: "plain" });
    // Every client reads both in place: a picture written before still reads the same.
    const old = build(withAfterHeader(text(CHOICE)));
    expect(readPicture(old)).toEqual(readPicture300(old));
  });

  it("never writes a tag its own reader refuses", () => {
    const shellfolk = { family: "shellfolk", shell: "dome", color: "green" };
    expect(pictureWithChoice(png(), { ...shellfolk, head: null } as never)).toBeNull();
    expect(pictureWithChoice(png(), { ...shellfolk, head: "fedora" } as never)).toBeNull();
  });

  it("keeps one tag: writing either kind replaces the other, and a broken version 2 tag", () => {
    const once = pictureWithChoice(png(), worn)!;
    const back = pictureWithChoice(once, LANTERN)!;
    expect(tags(back)).toHaveLength(1);
    expect(readPicture(back)).toEqual({ kind: "creature", choice: LANTERN });
    expect(tags(pictureWithChoice(back, worn)!)).toHaveLength(1);
    const broken = build(withAfterHeader({ type: "tEXt", data: ascii(AVATAR_PNG_KEYWORD_V2) }));
    const fixed = pictureWithChoice(broken, worn)!;
    expect(tags(fixed)).toHaveLength(1);
    expect(readPicture(fixed)).toEqual({ kind: "creature", choice: worn });
  });

  it("refuses two tags, version 2 text under the first keyword, version 1 under the second, and a broken tag", () => {
    const invalid = { kind: "invalid" };
    expect(readPicture(build(withAfterHeader(v1, v2)))).toEqual(invalid);
    expect(readPicture(build(withAfterHeader(v2, v2)))).toEqual(invalid);
    expect(readPicture(build(withAfterHeader(v2)))).toMatchObject({ kind: "creature" });
    const v2UnderOld = build(withAfterHeader(text(`${V2_BASE}&head=beret&trim=pink`)));
    expect(readPicture(v2UnderOld)).toEqual(invalid);
    expect(readPicture300(v2UnderOld)).toEqual(invalid);
    expect(readPicture(build(withAfterHeader(text(CHOICE, AVATAR_PNG_KEYWORD_V2))))).toEqual(
      invalid,
    );
    // The second keyword with no separator at all is broken, alone or beside a valid tag.
    for (const data of [
      ascii(AVATAR_PNG_KEYWORD_V2),
      ascii(`${AVATAR_PNG_KEYWORD_V2}v=2&head=beret`),
    ]) {
      expect(readPicture(build(withAfterHeader({ type: "tEXt", data })))).toEqual(invalid);
      expect(readPicture(build(withAfterHeader({ type: "tEXt", data }, v1)))).toEqual(invalid);
      // #300 passes over it, as it always has.
      expect(readPicture300(build(withAfterHeader({ type: "tEXt", data }, v1)))).toMatchObject({
        kind: "creature",
      });
    }
    // Other keywords that merely start the same are someone else's text.
    expect(readPicture(build(withAfterHeader(text("x", `${AVATAR_PNG_KEYWORD_V2}x`))))).toEqual({
      kind: "plain",
    });
    expect(
      readPicture(build(withAfterHeader(text("x", `${AVATAR_PNG_KEYWORD_V2}x`), v2))),
    ).toMatchObject({ kind: "creature" });
  });

  it("keeps #300's limits for version 2: 200 bytes of text, its checksum, nothing after the end, 128 chunks", () => {
    const long = `${V2_BASE}&head=beret&trim=pink`;
    expect(
      readPicture(build(withAfterHeader(text(long.padEnd(201, "x"), AVATAR_PNG_KEYWORD_V2)))),
    ).toEqual({ kind: "invalid" });
    expect(readPicture(build(withAfterHeader({ ...v2, crc: 0 })))).toEqual({ kind: "invalid" });
    expect(readPicture(build(withAfterHeader(v2), [0]))).toEqual({ kind: "invalid" });
    expect(readPicture(build(withAfterHeader({ type: "tEXt", data: [...v2.data, 0xe9] })))).toEqual(
      { kind: "invalid" },
    );
    const [ihdr, idat, iend] = baseChunks() as [RawChunk, RawChunk, RawChunk];
    const full = build([ihdr, ...new Array(125).fill({ type: "teXt", data: [] }), idat, iend]);
    expect(pictureWithChoice(full, worn)).toBeNull();
    // Not canonical base64: the same bytes with a pad bit set in the last character.
    const good = pictureWithChoice(png(), worn)!;
    expect(good.endsWith("I=")).toBe(true);
    expect(readPicture(`${good.slice(0, -2)}J=`)).toEqual({ kind: "invalid" });
  });
});
