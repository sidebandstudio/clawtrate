// Paint the chat at 300 by 200 and previews at the same height, framed to their width. The theme id (or a copy's
// kept seed) fixes the positions of individual stars, clouds and reflections across redraws and window resizes.
import { mix, type Mode } from "./colour.ts";
import { seeded } from "./designer/light.ts";
import type { Scene } from "./theme-settings.ts";
import { THEMES, type Theme } from "./themes.ts";

type Colours = [Scene, string, string, string, string, string, string, string];
const gallery: Record<string, Colours> = {
  clawtrate: [
    "harbor",
    "#073039",
    "#12938e",
    "#a6f0d5",
    "#fff5c7",
    "#328183",
    "#18535e",
    "#092336",
  ],
  sundown: ["cape", "#282142", "#c76575", "#ffbd7c", "#fff3c8", "#985574", "#493656", "#171730"],
  downtown: ["city", "#12102b", "#49338b", "#ff3975", "#fff33d", "#37328b", "#292153", "#0b0a1d"],
  ocean: ["alpine", "#112e62", "#387fc9", "#a6dbfc", "#fff7df", "#548ccb", "#245482", "#122746"],
  iris: ["night", "#241950", "#886ec6", "#eab4ec", "#fff0fd", "#906aba", "#50398a", "#231747"],
  grove: ["pines", "#0c3538", "#459881", "#e6edb6", "#fff7cc", "#609b75", "#285b55", "#102f31"],
  blossom: ["petals", "#4c234d", "#d2608c", "#ffcbbb", "#fff4d1", "#af527a", "#792e58", "#371638"],
  ember: ["desert", "#362337", "#c94230", "#ff9c49", "#ffe59c", "#c94826", "#8b2d2c", "#371a28"],
  moonrise: ["night", "#0a142f", "#4245a4", "#fa9ebd", "#fff1d9", "#6055a7", "#322f74", "#171637"],
  lagoon: ["isle", "#003759", "#129ea8", "#ffe3a1", "#fff8de", "#338e95", "#006071", "#073047"],
  solstice: ["alpine", "#594034", "#dc8851", "#ffe29d", "#ffffde", "#c27b47", "#774440", "#332133"],
  graphite: ["peaks", "#20252a", "#787e89", "#e7e4de", "#ffffff", "#7e8892", "#454753", "#171821"],
  orchid: ["petals", "#321439", "#9b4199", "#ffb2c8", "#ffedd4", "#aa5b9c", "#5c2462", "#260d33"],
  afterglow: ["isle", "#2a2143", "#b04879", "#ffab72", "#fff8ca", "#993c73", "#593267", "#221837"],
};

const fallback: Scene[] = [
  "harbor",
  "night",
  "alpine",
  "isle",
  "cape",
  "pines",
  "desert",
  "city",
  "peaks",
  "aurora",
];
const subjects: [Scene, RegExp][] = [
  [
    "city",
    /\b(city|cities|downtown|neon|skyline|avenue|electric|district|cyber\w*|blue hour|drive|arcade|circuit|phosphor|tokyo)\b/i,
  ],
  ["aurora", /\b(aurora|northern lights|polar|arctic)\b/i],
  ["desert", /\b(desert|dunes?|fire|sandstone|canyon|terracotta|embers?)\b/i],
  [
    "petals",
    /\b(blossoms?|orchid|petals?|cherry|bloom|sakura|plum|hanami|rosewater|kyoto|roses?)\b/i,
  ],
  ["isle", /\b(island|beach|lagoon|tropical|palm|poolside|isles?|reef)\b/i],
  [
    "harbor",
    /\b(harbou?r|ocean|sea|shores?|shoreline|water|marine|bay|coast|tides?|tidal|tidepool|current|sailing|sail|harborview)\b/i,
  ],
  [
    "pines",
    /\b(pines?|garden|forest|woods?|woodland|mint|tea|matcha|jade|autumn|harvest|copperwood|evergreen|moss|green)\b/i,
  ],
  ["alpine", /\b(alps|alpine|mountains?|ice|glacier|fjord|frost|snow|winter)\b/i],
  ["cape", /\b(sundown|dawn|dusk|sunset|sunrise|lighthouse|gold|golden hour|paper lantern)\b/i],
  ["night", /\b(midnight|moon\w*|stars?|night|cosmic|galaxy|nocturne|infinity|space)\b/i],
  ["peaks", /\b(ironwork|blackout|graphite|monochrome|peaks?)\b/i],
];

function seedOf(id: string) {
  let seed = 137;
  for (const letter of id) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
  return seed;
}

export function landscape(theme: Theme, mode: Mode) {
  // Adjusting a gallery theme makes a new id. Keep the same illustration on each side
  // that still has the original colours and subject, including after import.
  const sameColours = (each: Theme, side: Mode) =>
    (Object.keys(each[side]) as (keyof Theme["dark"])[]).every(
      (role) => each[side][role] === theme[side][role],
    );
  const original =
    theme.saved && theme.scene && theme.look
      ? THEMES.find(
          (each) =>
            gallery[each.id]?.[0] === theme.scene &&
            // A copy from before seeds were kept drew its own details once either side changed.
            // An inferred picture can have a gallery theme's colours but its own details.
            (theme.seed === undefined
              ? sameColours(each, "dark") && sameColours(each, "light")
              : theme.seed === seedOf(each.id) &&
                (sameColours(each, "dark") || sameColours(each, "light"))),
        )
      : undefined;
  // Both sides keep the original's details, a changed side in its own colours.
  const seed = theme.seed ?? seedOf(original?.id ?? theme.id);
  const id = original && sameColours(original, mode) ? original.id : theme.id;
  const { accent, second, canvas } = theme[mode];
  const shade = mix(canvas, "#090c24", 0.42);
  const preset = gallery[id];
  const scene =
    theme.scene ??
    preset?.[0] ??
    subjects.find(([, pattern]) => pattern.test(theme.name))?.[0] ??
    fallback[seed % fallback.length]!;
  const [, sky, low, haze, lit, mid, deep, ink] =
    preset ??
    ([
      scene,
      mix(shade, second, 0.25),
      mix(shade, mix(accent, second, 0.28), 0.74),
      mix(accent, "#ffedc7", 0.12),
      scene === "city" ? accent : mix(accent, "#fffae8", 0.8),
      mix(shade, accent, 0.42),
      mix(shade, second, 0.235),
      mix(shade, "#080a1a", 0.48),
    ] as Colours);
  const base = { scene, seed, glow: preset ? undefined : second, day: mode === "light" };
  return mode === "dark"
    ? { ...base, sky, low, haze, lit, mid, deep, ink }
    : {
        ...base,
        sky: mix(low, "#e9fafd", 0.45),
        low: mix(low, haze, 0.48),
        haze: mix(haze, "#fff9e4", 0.52),
        lit: "#fffdf1",
        mid: mix(mid, haze, 0.25),
        deep: mix(deep, haze, 0.17),
        ink: mix(ink, mid, 0.22),
      };
}

type Paint = string | CanvasGradient;
function brushes(ctx: CanvasRenderingContext2D) {
  function fill(colour: Paint, alpha = 1) {
    ctx.fillStyle = colour;
    ctx.globalAlpha = alpha;
  }
  function gradient(from: number, to: number, ...colours: string[]) {
    const paint = ctx.createLinearGradient(0, from, 0, to);
    colours.forEach((colour, index) => paint.addColorStop(index / (colours.length - 1), colour));
    return paint;
  }
  function box(x: number, y: number, w: number, h: number, colour: Paint, alpha = 1) {
    fill(colour, alpha);
    ctx.fillRect(x, y, w, h);
  }
  function disk(x: number, y: number, r: number, colour: Paint, alpha = 1) {
    fill(colour, alpha);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  function halo(x: number, y: number, r: number, colour: string, alpha: number) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, colour);
    light.addColorStop(1, colour + "00");
    box(x - r, y - r, r * 2, r * 2, light, alpha);
  }
  function shape(path: string | Path2D, colour: Paint, alpha = 1) {
    fill(colour, alpha);
    ctx.fill(typeof path === "string" ? new Path2D(path) : path);
  }
  return { gradient, box, disk, halo, shape };
}

export function drawLandscape(
  ctx: CanvasRenderingContext2D,
  art: ReturnType<typeof landscape>,
  view: "chat" | "card" | "header" = "chat",
) {
  const chat = view === "chat";
  const small = view === "card";
  const span = chat ? 300 : (200 * ctx.canvas.width) / ctx.canvas.height;
  const { scene, seed, day, sky, low, haze, lit, mid, deep, ink, glow } = art;
  const random = seeded(seed);
  const between = (a: number, b: number) => a + (b - a) * random();
  const { box, disk, halo, shape, gradient } = brushes(ctx);
  ctx.save();
  ctx.scale(ctx.canvas.width / span, ctx.canvas.height / 200);
  const cape = scene === "cape",
    city = scene === "city",
    night = scene === "night",
    desert = scene === "desert";
  const sailing = scene === "harbor" || scene === "isle";
  const mountains = night || scene === "peaks" || scene === "alpine";
  const horizon = cape ? 142 : city ? 150 : sailing ? 130 : 136;
  const sun = chat
      ? 186
      : span * (small ? (cape ? 0.43 : city ? 0.55 : 0.5) : span < 520 ? 0.62 : 0.655),
    height = cape ? 99 : city ? 80 : night ? 64 : scene === "pines" ? 78 : desert ? 89 : 88;
  const radius = small ? 36 : cape ? 35 : city ? 41 : night ? 27 : desert ? 44 : 30;
  box(0, 0, span, 200, gradient(0, horizon, sky, low, haze));
  halo(sun, height, 165, lit, 0.25);
  if (!day)
    for (let i = 0; i < Math.ceil(span * 0.23); i++) {
      const x = between(0, span),
        y = between(0, 88);
      disk(x, y, i % 21 === 0 ? 1.16 : between(0.2, 0.77), lit, between(0.28, 1) * (1 - y / 115));
      if (i % 21 === 0) {
        box(x - 2.5, y, 5, 0.65, lit, 0.55);
        box(x, y - 2.7, 0.65, 5.4, lit, 0.6);
      }
    }
  if (scene === "aurora" || scene === "harbor" || night) {
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.strokeStyle = glow ?? (night ? "#c9a3ff" : sailing ? "#4df9be" : haze);
    ctx.lineWidth = 2.85;
    for (let wave = 0; wave < 2; wave++)
      for (let row = 0; row < 68; row++) {
        const t = row / 67;
        ctx.beginPath();
        for (let x = -5; x < span + 8; x += 3) {
          const angle = (4.3 * x) / span + 0.92 * t + wave * 1.83;
          ctx.lineTo(
            x,
            56 +
              22 * Math.cos(angle * 1.84) +
              10 * Math.sin(angle * 4) +
              1.8 * Math.sin(angle * 8) -
              24 * wave -
              83 * t,
          );
        }
        ctx.globalAlpha = (1 - t) ** 2 * (day ? 0.026 : night ? 0.048 : 0.067);
        ctx.stroke();
      }
    ctx.restore();
  }
  halo(sun, height, radius * 2.45, lit, 0.4);
  ctx.save();
  if (night && !day) {
    const cutout = new Path2D();
    cutout.rect(0, 0, span, 200);
    cutout.moveTo(sun + 1.39 * radius, height - 0.33 * radius);
    cutout.arc(sun + 0.48 * radius, height - 0.33 * radius, 0.91 * radius, 0, Math.PI * 2);
    ctx.clip(cutout, "evenodd");
  }
  disk(sun, height, radius, gradient(height - radius, height + radius, lit, mix(lit, haze, 0.56)));
  ctx.restore();
  if (city) {
    for (let i = 0; i < 7; i++) {
      const dy = 4 + 4.8 * i,
        half = Math.sqrt(radius ** 2 - dy ** 2);
      box(sun - half, height + dy, half * 2, 1 + i * 0.4, low, 0.76);
    }
  } else {
    const cloud = (
      x: number,
      y: number,
      width: number,
      size: number,
      colour: string,
      alpha: number,
    ) => {
      const outline = new Path2D();
      let noise = 0;
      for (let t = 0; t <= 1; t += 0.024) {
        noise = noise * 0.8 + between(-0.23, 0.23);
        outline.lineTo(
          x + (t - 0.5) * width,
          y -
            size *
              Math.sin(t * Math.PI) *
              (0.57 + 0.27 * Math.sin(9 * t) + noise + 0.5 * Math.sin(5 * t - 1)),
        );
      }
      outline.lineTo(x + 0.68 * width, y + 0.45);
      outline.lineTo(x + 0.29 * width, y + 0.13 * size);
      outline.lineTo(x - 0.32 * width, y + 1);
      shape(outline, colour, alpha);
    };
    for (let i = 0; i < 32; i++) {
      const x = between(0, span),
        y = between(30, 122),
        width = between(27, 141);
      if (Math.abs(x - sun) >= 67 || y >= height + 15)
        cloud(x, y, width, between(2, 11), i % 4 ? lit : sky, between(0.06, 0.24));
    }
    cloud(sun - 40, height + 12, 91, 4, lit, 0.73);
    cloud(sun + 60, height - 16, 55, 3.2, lit, 0.47);
    if (!night)
      for (const [x, y, scale, angle] of [
        [119, 58, 0.82, 0.15],
        [95, 69, 0.58, -0.08],
        [137, 47, 0.41, 0.26],
      ] as const) {
        ctx.save();
        ctx.translate(x + sun - 186, y);
        ctx.rotate(angle);
        ctx.scale(scale, scale);
        shape("M-10 -4Q-3 -4 -.5 0Q3 -5 10 -5Q3 -3 0 2.3Q-3 -2 -10 -4", ink);
        ctx.restore();
      }
  }

  function ridge(level: (x: number) => number, rough: number, colour: Paint, step = 2.2) {
    const edge = new Path2D();
    edge.moveTo(-3, 203);
    let noise = 0;
    for (let x = -3; x < span + 5; x += step) {
      noise = noise * 0.74 + between(-rough, rough);
      edge.lineTo(x, level(x) + noise);
    }
    edge.lineTo(span + 5, 203);
    shape(edge, colour);
  }
  const slope = (x: number) => Math.min(1, Math.abs(x - sun) / (chat ? 84 : span * 0.28));
  const hills = (x: number, d: number) =>
    11 * Math.sin(0.024 * x + d) + 3.6 * Math.sin(0.071 * x + 2 * d) + 7 * Math.cos(0.009 * x + d);
  if (city) {
    for (const colour of [mid, deep, ink]) {
      for (let x = -1; x < span;) {
        const w = between(7, 24),
          top = horizon - between(15, Math.abs(x - sun) < 32 ? 28 : 87);
        box(x, top, w, 160 - top, colour);
        box(x + 3, top - between(0, 10), 1, 11, colour);
        for (let y = top + 4; y < horizon; y += 4)
          for (let at = x + 3; at < x + w - 1; at += 3)
            if (random() > 0.64)
              box(at, y, 1.5, 1.7, random() > 0.5 ? lit : (glow ?? haze), between(0.3, 0.95));
        x += w;
      }
    }
    ctx.save();
    ctx.translate(sun - 186, 0);
    shape("M214 150V99H218V70H223V47H227L229 17L232 52H236V81H241V150Z", ink);
    box(225, 55, 2, 48, haze);
    disk(229, 17, 1.4, lit);
    ctx.restore();
  } else {
    ridge(
      (x) =>
        horizon -
        10 +
        (0.4 + slope(x)) * (hills(x, 3) - 21) -
        (mountains || scene === "pines" ? 19 * slope(x) : 0),
      desert ? 0.5 : 2.3,
      gradient(60, horizon, mid, mix(mid, haze, 0.53)),
      2,
    );
    if (mountains)
      for (const [x, y, scale] of [
        [297, 54, 0.89],
        [90, 66, 0.84],
        [251, 60, 1.05],
      ] as const) {
        ctx.save();
        ctx.translate(x + sun - 186, y);
        ctx.scale(scale, scale);
        shape(
          "M-138 89L-76 51 -63 49 -49 36 -36 32 -12 7 -8 10 0 0 7 12 12 13 20 24 27 25 43 46 52 47 72 54 120 89Z",
          mid,
        );
        shape("M0 0L27 25 43 46 72 54 120 89 49 89 24 64 8 54 14 53 -4 34 1 29 -7 18Z", deep, 0.8);
        shape(
          "M-49 36L-36 32 -12 7 -8 10 0 0 7 12 12 13 20 24 27 25 36 38 21 29 24 35 9 17 12 27 0 9 -10 30 -7 17 -32 42 -23 27Z",
          lit,
          0.9,
        );
        ctx.restore();
      }
    ridge(
      (x) => horizon + 1 + (hills(x, 8) - 27) * slope(x) + 3 * Math.cos(x * 0.06),
      desert ? 0.32 : 1.4,
      mix(mid, deep, 0.33),
    );
  }
  if (desert) {
    [mid, mix(mid, deep, 0.66), deep, ink].forEach((colour, i) => {
      const high = (x: number) =>
        122 + 19 * i + 16 * Math.sin(0.019 * x + 2.1 * i) + 4 * Math.cos(0.032 * x);
      ridge(high, 0.25, colour);
      const crest = new Path2D();
      const start = sun + 32 * (i - 2);
      for (let j = 0; j < 138; j += 2) {
        const x = start + (i % 2 ? -j : j);
        crest.lineTo(x, high(x) + 0.6);
      }
      crest.lineTo(start + (i % 2 ? -40 : 40), 143 + 19 * i);
      shape(crest, haze, 0.34 - i * 0.046);
    });
  } else {
    box(
      0,
      horizon,
      span,
      200 - horizon,
      gradient(horizon, 201, mix(haze, mid, city ? 0.8 : 0.49), city ? ink : deep, ink),
    );
    const sheen = ctx.createLinearGradient(sun - 104, 0, sun + 104, 0);
    sheen.addColorStop(0, lit + "00");
    sheen.addColorStop(0.5, haze);
    sheen.addColorStop(1, lit + "00");
    box(sun - 104, horizon, 208, 59, sheen, 0.38);
    for (let i = 0; i < (small ? 260 : 880); i++) {
      const y = between(horizon, 200),
        distance = (y - horizon) / (200 - horizon);
      box(
        between(0, span),
        y,
        between(0.7, 14) * (distance + 0.42),
        between(0.24, 1.3),
        random() > 0.68 ? lit : deep,
        between(0.09, 0.42),
      );
    }
    for (let i = 0; i < 142; i++) {
      const y = between(horizon, 200),
        distance = (y - horizon) / (200 - horizon),
        side = between(-1, 1);
      const width = between(1, 26) * (1 - 0.42 * Math.abs(side));
      box(
        sun + side * radius * (0.63 + 0.8 * distance) * (1 + 0.21 * Math.sin(0.3 * y)) - width / 2,
        y,
        width,
        between(0.38, 1.5),
        random() > 0.5 ? haze : lit,
        (1 - 0.51 * distance) * (1 - 0.65 * Math.abs(side)),
      );
    }
  }
  if (sailing) {
    ctx.save();
    ctx.translate(sun + Math.min(91, span * 0.143), horizon + 19);
    const scale = scene === "isle" ? 0.76 : 1.06;
    ctx.scale(scale, scale);
    shape("M-36 -3H31L19 5H-28Z", ink);
    shape("M-6 -73Q-10 -42 -33 -8L-7 -10Z", lit);
    shape("M-2 -69Q9 -24 26 -11L-2 -10Z", mix(lit, mid, 0.44));
    shape("M-6 -73L-13 -20 -33 -8 -7 -10Z", haze, 0.4);
    box(-4.67, -78, 1.35, 76, ink);
    shape("M-4 -70L26 -6 25 -7Z", ink);
    shape("M-4 -76L-18 -73 -4 -70Z", haze);
    for (let i = 0; i < 22; i++)
      box(between(-26, 12), between(6, 31), between(2, 15), between(0.55, 1.8), ink, 0.6);
    ctx.restore();
    ridge(
      (x) => 188 + 27 * Math.cos(((x - sun) * 8) / span) - Math.max(0, x - span * 0.84) ** 0.7,
      1,
      ink,
    );
    if (scene === "isle")
      for (let tree = 0; tree < 4; tree++) {
        ctx.save();
        ctx.translate(between(span - 32, span), between(40, 110));
        ctx.rotate(-between(0.12, 0.4));
        shape("M-3 144Q-17 25 -3 0H0Q-10 40 8 144Z", ink);
        for (let leaf = 0; leaf < 9; leaf++) {
          ctx.rotate(0.54);
          shape("M0 0Q-25 -21 -60 4L-46 1 -46 5 -28 -1 -37 5Q-18 -3 0 4Z", ink);
        }
        ctx.restore();
      }
  } else if (cape) {
    const lighthouse = chat ? 249 : sun + Math.min(142, span * 0.212);
    ridge((x) => Math.max(116, 184 - (x - lighthouse + 84) * 0.8) + 3 * Math.sin(x * 0.16), 2, ink);
    ctx.save();
    ctx.translate(lighthouse, 117);
    shape("M-14 1L-7 -58H7L14 1Z", ink);
    shape("M-12 0L-7 -56H5L7 0Z", lit);
    shape("M-3 -56H6L11 0H1Z", mid);
    shape("M-6 -41H7L8 -32H-8ZM-10 -18H10L11 -9H-11Z", deep);
    box(-7, -76, 14, 20, ink);
    box(-5, -74, 10, 9, lit);
    shape("M-10 -75L0 -84 10 -75ZM-10 -65H10L7 -55H-8Z", ink);
    shape("M-7 -69L-149 -45V-61Z", lit, 0.15);
    shape("M5 1V-14L17 -23H39L47 -16V1Z", ink);
    box(11, -11, 5, 5, lit);
    box(32, -11, 4, 5, lit);
    halo(-3, -71, 19, "#ffd097", 0.7);
    ctx.restore();
    ridge((x) => 203 + 9 * Math.cos(x * 0.032) - Math.max(0, span * 0.41 - x) * 0.28, 1.5, ink);
  } else if (!city && !desert) {
    const bank = (x: number) => 175 - 60 * slope(x) ** 2 + Math.sin(x * 0.04) * 5;
    ridge(bank, 0.92, deep);
    ridge((x) => bank(x) + 42, 2, ink);
    if (scene === "petals") {
      for (const x of [27, span - 8]) {
        ctx.save();
        ctx.translate(x, 181);
        shape(
          "M-9 8Q10 -33 3 -52L-25 -94L-3 -80L-15 -114L5 -78L40 -105L9 -59L70 -77L13 -50L23 3Z",
          ink,
        );
        for (let i = 0; i < 440; i++) {
          const dx = between(-82, 82);
          disk(
            dx,
            between(-136, -90) + Math.abs(dx) * 0.49,
            between(2, 10),
            [mid, deep, mix(low, haze, 0.35)][i % 3]!,
          );
        }
        ctx.restore();
      }
      for (let i = 0; i < 88; i++)
        box(between(55, span), between(66, 194), between(0.8, 3), between(0.6, 1.6), lit, 0.69);
    } else {
      for (let x = 0; x < span; x += between(2, 6)) {
        if (slope(x) < 0.26) continue;
        const h = between(6, scene === "pines" ? 87 : 42) * slope(x);
        const y = bank(x) + between(4, 45);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(h, h);
        shape(
          "M0 -1L-.1 -.6H-.05L-.13 -.33H-.08L-.17 0H.17L.08 -.33H.13L.05 -.6H.1Z",
          y > bank(x) + 24 ? ink : deep,
        );
        ctx.restore();
      }
      if (night || scene === "pines") {
        ctx.save();
        ctx.translate(sun + Math.min(79, 0.17 * span), 169);
        shape("M-74 9L-43 -4 -14 -9 65 0 62 12Z M-18 -6V-23L-7 -34H19L31 -23V0Z", ink);
        box(17, -39, 4, 13, ink);
        box(-11, -23, 7, 9, lit);
        box(8, -21, 5, 6, haze);
        halo(-8, -18, 17, haze, 0.52);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}
