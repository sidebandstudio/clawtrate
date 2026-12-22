// Keep the compact drawing for later refinements. A painter can read each layer as numbers,
// known operations and rebuilt colours, without interpreting the model's text as markup.
export type Drawing = { top: string; bottom: string; layers: string[]; scatter?: number[] };

export const BRUSHES = [
  "pines",
  "stars",
  "lights",
  "leaves",
  "birds",
  "sparks",
  "ripples",
] as const;
export const LAYER_PATTERN = "^[a-zA-Z0-9.#, -]+$";
const alphabet = new RegExp(LAYER_PATTERN);
const arity = { M: 2, C: 6, V: 1, H: 1, L: 2, Q: 4, Z: 0 } as const;
type Command = keyof typeof arity;
type Step = { command: Command; values: number[] };
type Bounds = { x: number; y: number; width: number; height: number };

export type DrawingLayer = { colour: string; opacity: number } & (
  | { kind: "line"; stroke: number; path: Step[] }
  | { kind: "fill"; end: string; path: Step[] }
  | (Bounds & { kind: "disc" | "glow" })
  | (Bounds & { kind: (typeof BRUSHES)[number]; count: number })
);

export function fullHex(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) return;
  return "#" + Number.parseInt(value.slice(1), 16).toString(16).padStart(6, "0");
}

function decimal(token: string | undefined, min = -3200, max = 3200): number | undefined {
  if (!token || !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) return;
  const n = Number(token);
  return n >= min && n <= max ? n : undefined;
}

function pathOf(text: string): Step[] | undefined {
  // Match a stray character as its own token so even a single misplaced sign is refused.
  const tokens = text.match(/-?(?:\d+(?:\.\d*)?|\.\d+)|\S/g);
  if (!tokens || tokens.length > 640 || tokens[0] !== "M") return;
  const steps: Step[] = [];
  let command: Command | undefined;
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (Object.hasOwn(arity, token)) {
      command = token as Command;
      i++;
    }
    if (!command) return;
    const values: number[] = [];
    for (let j = 0; j < arity[command]; j++) {
      const value = decimal(tokens[i++]);
      if (value === undefined) return;
      values.push(value);
    }
    steps.push({ command, values });
    // A second pair after M means L. After Z another command is mandatory.
    if (command === "M") command = "L";
    else if (command === "Z") command = undefined;
  }
  return steps;
}

/** Opacity is a fraction. Brush counts are also checked across the drawing by readDrawing. */
export function readLayer(line: unknown): DrawingLayer | undefined {
  if (typeof line !== "string" || line.length > 1600 || !alphabet.test(line)) return;
  const parts = line.trim().split(/[ ,]+/);
  if (parts[0] === "brush" && BRUSHES.some((name) => name === parts[1])) parts.shift();
  const kind = parts.shift()?.toLowerCase();
  const colour = fullHex(parts.shift());
  const end = kind === "fill" ? fullHex(parts.shift()) : colour;
  const percent = decimal(parts.shift(), 0, 100);
  if (!colour || !end || percent === undefined) return;
  const paint = { colour, opacity: percent / 100 };
  if (kind === "line" || kind === "fill") {
    const stroke = kind === "line" ? decimal(parts.shift(), 0.1, 16) : 0;
    const path = pathOf(parts.join(" "));
    if (!path || stroke === undefined) return;
    return kind === "line" ? { ...paint, kind, path, stroke } : { ...paint, kind, path, end };
  }
  const [x, y, width, height, count] = parts.map((part) => decimal(part));
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width <= 0 ||
    height <= 0
  )
    return;
  const shape = { ...paint, x, y, width, height };
  if (kind === "disc" || kind === "glow")
    return parts.length === 4 ? { ...shape, kind } : undefined;
  const brush = BRUSHES.find((name) => name === kind);
  if (
    !brush ||
    parts.length !== 5 ||
    count === undefined ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 250
  )
    return;
  return { ...shape, kind: brush, count };
}

export function readDrawing(input: unknown): Drawing | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const data = input as Record<string, unknown>;
  const top = fullHex(data.top);
  const bottom = fullHex(data.bottom);
  const { layers, scatter } = data;
  if (!top || !bottom || !Array.isArray(layers) || layers.length < 4 || layers.length > 56) return;
  const drawing: Drawing = { top, bottom, layers: [] };
  let chars = 0;
  let marks = 0;
  for (const line of layers) {
    if (typeof line !== "string") return;
    chars += line.length;
    if (chars > 10500) return;
    const layer = readLayer(line);
    if (!layer) return;
    if ("count" in layer) marks += layer.count;
    if (marks > 1750) return;
    drawing.layers.push(line);
  }
  if (scatter !== undefined) {
    if (!Array.isArray(scatter) || scatter.length !== layers.length + 1) return;
    drawing.scatter = [];
    for (const seed of scatter) {
      if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return;
      drawing.scatter.push(seed);
    }
  }
  return drawing;
}
