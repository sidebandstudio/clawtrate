// Paint only operations decoded by the drawing reader. No path string or model
// text is interpreted by the browser. All coordinates refer to a 1200 × 800 page.
import { readLayer, type Drawing, type DrawingLayer } from "./designer/drawing.ts";

type Context = CanvasRenderingContext2D;
type Brush = Extract<DrawingLayer, { count: number }>;
type Random = () => number;

function seedFor(text: string) {
  let seed = 134777;
  for (const c of text) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0;
  return seed;
}

// Capture the start of each scatter stream, so inserting a foreground layer
// never moves stars, trees or grain in parts of the drawing that didn't change.
export function keepDetails(previous: Drawing, next: Drawing): Drawing {
  const seeds = previous.scatter ?? paintLayers(previous);
  const known = new Map<string, number[]>();
  previous.layers.forEach((line, index) => {
    const entries = known.get(line) ?? [];
    entries.push(seeds[index]!);
    known.set(line, entries);
  });
  const scatter = next.layers.map(
    (line, index) => known.get(line)?.shift() ?? seedFor(line + "|" + index),
  );
  scatter.push(seeds.at(-1)!);
  return { ...next, scatter };
}

function strokeOrFill(ctx: Context, layer: Extract<DrawingLayer, { path: unknown }>) {
  let x = 0,
    y = 0,
    startX = 0,
    startY = 0,
    top = Infinity,
    bottom = -Infinity;
  ctx.beginPath();
  for (const { command, values: v } of layer.path) {
    if (command === "Z") {
      ctx.closePath();
      x = startX;
      y = startY;
      continue;
    }
    if (command !== "V") x = command === "H" ? v[0]! : v.at(-2)!;
    if (command !== "H") y = v.at(-1)!;
    switch (command) {
      case "M":
        startX = x;
        startY = y;
        ctx.moveTo(x, y);
        break;
      case "V":
      case "H":
      case "L":
        ctx.lineTo(x, y);
        break;
      case "Q":
        ctx.quadraticCurveTo(v[0]!, v[1]!, x, y);
        break;
      case "C":
        ctx.bezierCurveTo(v[0]!, v[1]!, v[2]!, v[3]!, x, y);
        break;
    }
    top = Math.min(y, top);
    bottom = Math.max(y, bottom);
  }
  if (layer.kind === "line") {
    ctx.lineWidth = layer.stroke;
    ctx.stroke();
  } else {
    ctx.fillStyle = gradient(ctx, top, Math.max(top + 1, bottom), layer.colour, layer.end);
    ctx.fill();
  }
}

function gradient(ctx: Context, y: number, end: number, first: string, last: string) {
  const paint = ctx.createLinearGradient(0, y, 0, end);
  paint.addColorStop(0, first);
  paint.addColorStop(1, last);
  return paint;
}

function brush(ctx: Context | undefined, layer: Brush, random: Random) {
  const { x, y, width, height, count, kind, opacity } = layer;
  const columns = Math.max(1, Math.round(Math.sqrt((count * width) / Math.max(height, 1))));
  for (let i = 0; i < count; i++) {
    const u = x + random() * width,
      v = y + random() * height;
    const size = 0.25 + random() ** 2;
    const alpha = opacity * (0.45 + 0.55 * random());
    if (ctx) {
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 0.8 + size;
    }
    switch (kind) {
      case "pines": {
        const centre = x + ((i + random()) * width) / count;
        const h = height * (0.36 + 0.64 * random());
        const crown = y + height - h;
        if (ctx) {
          ctx.globalAlpha = opacity;
          ctx.fillRect(centre - h * 0.009, crown, h * 0.018, h);
        }
        for (let j = 0; j < 12; j++) {
          const base = crown + j * 0.062 * h;
          const span = h * (0.024 + j * 0.012);
          const right = span * (0.83 + random() * 0.34);
          const left = span * (0.83 + random() * 0.34);
          if (!ctx) continue;
          ctx.beginPath();
          ctx.moveTo(centre, base);
          ctx.lineTo(centre + right, base + h * 0.18);
          ctx.lineTo(centre, base + h * 0.145);
          ctx.lineTo(centre - left, base + h * 0.18);
          ctx.fill();
        }
        break;
      }
      case "birds": {
        const wing = size * 5 + 2;
        ctx?.beginPath();
        ctx?.moveTo(u - wing, v - wing * 0.45);
        ctx?.quadraticCurveTo(u - wing / 2, v - wing * 0.43, u, v);
        ctx?.quadraticCurveTo(u + wing * 0.45, v - wing * 0.65, u + wing, v - wing * 0.85);
        ctx?.stroke();
        break;
      }
      case "lights": {
        if (random() > 0.79) break;
        const w = 2.1 + random() * 3,
          h = 3.4 + random() * 3.5;
        ctx?.fillRect(
          x + (((i % columns) + 0.5) * width) / columns,
          y + ((Math.floor(i / columns) + 0.5) * height) / Math.ceil(count / columns),
          w,
          h,
        );
        break;
      }
      case "ripples": {
        const h = 0.8 + random() * 1.7;
        ctx?.fillRect(u, v, Math.min(0.09 * width, 64) * size, h);
        break;
      }
      case "leaves": {
        const angle = random() * 4;
        ctx?.beginPath();
        ctx?.ellipse(u, v, 2 + size * 4.5, 0.8 + size * 1.7, angle, 0, 2 * Math.PI);
        ctx?.fill();
        break;
      }
      case "stars":
      case "sparks": {
        const radius = kind === "stars" ? size : size * 1.7;
        ctx?.beginPath();
        ctx?.arc(u, v, radius, 0, 2 * Math.PI);
        ctx?.fill();
        if (random() < 0.08 && ctx) {
          ctx.globalAlpha = alpha * 0.6;
          ctx.fillRect(u - 3 * radius, v - 0.32, 6 * radius, 0.64);
          ctx.fillRect(u - 0.32, v - 4 * radius, 0.64, 8 * radius);
        }
      }
    }
  }
}

// With no canvas, replay only the random choices. This also works after a reload.
function paintLayers(art: Drawing, ctx?: Context) {
  let seed = seedFor(art.layers.join("|"));
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const seeds = art.layers.map((line, index) => {
    const layer = readLayer(line);
    if (!layer) throw new Error("Invalid drawing layer");
    seed = art.scatter?.[index] ?? seed;
    const start = seed;
    if (!ctx) {
      if ("count" in layer) brush(undefined, layer, random);
      return start;
    }
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = layer.colour;
    ctx.globalAlpha = layer.opacity;
    if ("path" in layer) strokeOrFill(ctx, layer);
    else if ("count" in layer) brush(ctx, layer, random);
    else {
      ctx.translate(layer.x, layer.y);
      ctx.scale(layer.width, layer.height);
      if (layer.kind === "glow") {
        const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        halo.addColorStop(0, layer.colour);
        halo.addColorStop(0.45, layer.colour + "87");
        halo.addColorStop(1, layer.colour + "00");
        ctx.fillStyle = halo;
      }
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
    return start;
  });
  seed = art.scatter?.[art.layers.length] ?? seed;
  seeds.push(seed);
  if (ctx) paper(ctx, random);
  return seeds;
}

function paper(ctx: Context, random: Random) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 132;
  const ink = tile.getContext("2d");
  if (!ink) throw new Error("Missing paper surface");
  const image = ink.createImageData(tile.width, tile.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const tone = random() > 0.5 ? 255 : 0;
    image.data.fill(tone, i, i + 3);
    image.data[i + 3] = Math.floor(17 * random());
  }
  ink.putImageData(image, 0, 0);
  const pattern = ctx.createPattern(tile, "repeat");
  if (!pattern) throw new Error("Missing paper pattern");
  ctx.resetTransform();
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

export function drawArt(ctx: Context, art: Drawing) {
  const { width, height } = ctx.canvas;
  const scale = Math.max(width / 1200, height / 800);
  ctx.save();
  ctx.setTransform(
    scale,
    0,
    0,
    scale,
    (width - 1200 * scale) * 0.71,
    (height - 800 * scale) * 0.525,
  );
  ctx.fillStyle = gradient(ctx, 0, 700, art.top, art.bottom);
  ctx.fillRect(0, 0, 1200, 800);
  ctx.lineJoin = ctx.lineCap = "round";
  paintLayers(art, ctx);
  ctx.restore();
}
