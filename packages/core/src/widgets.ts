// Widgets a bot designs for the iPhone's Home Screen and Lock Screen. A bot writes a layout for each
// size once (`WidgetDesign`) and the values beside it (`WidgetData`), so new values never need a new
// layout. `showWidget` puts the two together into blocks with no paths left in them
// (`ShownBlock`), which is all that a screen draws: the widget extension in Swift, and the
// interface's own preview.
import { utf8Length } from "./encoding.ts";

export const WIDGET_SIZES = [
  "small",
  "medium",
  "large",
  "circular",
  "rectangular",
  "inline",
] as const;
export type WidgetSize = (typeof WIDGET_SIZES)[number];

export const WIDGET_NAME_MAX_CHARS = 40;
export const WIDGET_TEXT_MAX_CHARS = 200;
export const WIDGET_BUTTON_CONTROLS = /[\p{Cc}\p{Bidi_Control}]/u;
export const MAX_WIDGET_DESIGN_BYTES = 16 * 1024;
export const MAX_WIDGET_DATA_BYTES = 8 * 1024;
/** The most blocks one size may have once its lists are filled in. */
export const MAX_WIDGET_BLOCKS = 80;
export const MAX_WIDGET_DEPTH = 6;
export const MAX_WIDGET_ROWS = 8;
export const MAX_WIDGET_POINTS = 120;
export const MAX_WIDGET_STEPS = 12;
/** The most later moments one update may carry. */
export const MAX_WIDGET_MOMENTS = 24;

/** Each is an SF Symbol. A closed list, so a widget never has an empty place for one iOS lacks. */
export const WIDGET_ICONS = {
  alarm: "alarm.fill",
  arrowDown: "arrow.down",
  arrowUp: "arrow.up",
  bag: "bag.fill",
  bank: "building.columns.fill",
  basketball: "basketball.fill",
  battery: "battery.75percent",
  bed: "bed.double.fill",
  bell: "bell.fill",
  bike: "bicycle",
  bolt: "bolt.fill",
  book: "book.fill",
  box: "shippingbox.fill",
  brain: "brain.head.profile",
  briefcase: "briefcase.fill",
  bug: "ladybug.fill",
  building: "building.2.fill",
  bus: "bus.fill",
  calendar: "calendar",
  camera: "camera.fill",
  car: "car.fill",
  cart: "cart.fill",
  cap: "graduationcap.fill",
  chart: "chart.bar.fill",
  check: "checkmark",
  checkCircle: "checkmark.circle.fill",
  child: "figure.child",
  circle: "circle",
  clock: "clock.fill",
  cloud: "cloud.fill",
  code: "chevron.left.forwardslash.chevron.right",
  cup: "cup.and.saucer.fill",
  document: "doc.text.fill",
  dollar: "dollarsign.circle.fill",
  drop: "drop.fill",
  dumbbell: "dumbbell.fill",
  envelope: "envelope.fill",
  film: "film.fill",
  flag: "flag.fill",
  flame: "flame.fill",
  folder: "folder.fill",
  fork: "fork.knife",
  game: "gamecontroller.fill",
  gift: "gift.fill",
  globe: "globe",
  headphones: "headphones",
  heart: "heart.fill",
  hourglass: "hourglass",
  house: "house.fill",
  key: "key.fill",
  laptop: "laptopcomputer",
  leaf: "leaf.fill",
  lightbulb: "lightbulb.fill",
  lock: "lock.fill",
  map: "map.fill",
  message: "message.fill",
  moon: "moon.fill",
  music: "music.note",
  news: "newspaper.fill",
  paint: "paintbrush.fill",
  paw: "pawprint.fill",
  person: "person.fill",
  people: "person.2.fill",
  phone: "phone.fill",
  pill: "pills.fill",
  pin: "mappin",
  plane: "airplane",
  rain: "cloud.rain.fill",
  repeat: "arrow.trianglehead.2.clockwise",
  run: "figure.run",
  server: "server.rack",
  snow: "snowflake",
  soccer: "soccerball",
  sparkle: "sparkles",
  star: "star.fill",
  sun: "sun.max.fill",
  tag: "tag.fill",
  terminal: "terminal.fill",
  thermometer: "thermometer.medium",
  tool: "wrench.and.screwdriver.fill",
  train: "tram.fill",
  tree: "tree.fill",
  trend: "chart.line.uptrend.xyaxis",
  trophy: "trophy.fill",
  umbrella: "umbrella.fill",
  wallet: "creditcard.fill",
  warning: "exclamationmark.triangle.fill",
  wifi: "wifi",
  wind: "wind",
} as const;
export type WidgetIcon = keyof typeof WIDGET_ICONS;

/** The bots' first eight colours, each a step darker on light, so that words in it can be read. */
export const WIDGET_COLORS = {
  green: { light: "#1f7a38", dark: "#58c26f" },
  blue: { light: "#2f5fd6", dark: "#7da4ff" },
  orchid: { light: "#9a3fb8", dark: "#cf7ee8" },
  violet: { light: "#6b49d1", dark: "#b49aff" },
  yellow: { light: "#8a5b00", dark: "#f6bd3b" },
  pink: { light: "#c2305f", dark: "#ff7fa7" },
  sky: { light: "#0a6e9e", dark: "#45bdf5" },
  lime: { light: "#4c7a10", dark: "#a5d955" },
} as const;
export type WidgetTint = keyof typeof WIDGET_COLORS;
export const WIDGET_TINTS = Object.keys(WIDGET_COLORS) as WidgetTint[];

/** `tint` is the widget's own colour. `warn` means something needs the person; `bad` went wrong. */
export const WIDGET_TONES = ["plain", "quiet", "tint", "good", "warn", "bad"] as const;
export type WidgetTone = (typeof WIDGET_TONES)[number];

export const WIDGET_TEXT_STYLES = [
  "hero",
  "figure",
  "headline",
  "title",
  "body",
  "note",
  "label",
] as const;
export type WidgetTextStyle = (typeof WIDGET_TEXT_STYLES)[number];

/** What is behind it: light or dark with a breath of the widget's colour, with none, or the colour itself. */
export const WIDGET_FILLS = ["soft", "plain", "tint"] as const;
export type WidgetFill = (typeof WIDGET_FILLS)[number];

export const WIDGET_GAPS = ["none", "small", "medium", "large"] as const;
export type WidgetGap = (typeof WIDGET_GAPS)[number];
export const WIDGET_ALIGNS = ["start", "center", "end"] as const;
export type WidgetAlign = (typeof WIDGET_ALIGNS)[number];

/**
 * How a time is drawn. iOS keeps `left`, `ago` and `timer` right by itself between updates.
 * `left`: "in 2 hours". `ago`: "3 minutes ago". `timer`: 1:59:58. `days`: 18, the midnights until
 * then. `clock`: 9:30 AM. `day`: Today, Tomorrow, then Tue, Jan 5. `weekday`: Tue.
 */
export const WIDGET_TIMES = ["left", "ago", "timer", "days", "clock", "day", "weekday"] as const;
export type WidgetTime = (typeof WIDGET_TIMES)[number];

export type WidgetValue = string | number | boolean | null | WidgetValue[] | WidgetValues;
export interface WidgetValues {
  [key: string]: WidgetValue;
}

/** Words with `{path}` in them, or a value given whole by a path alone: `"{steps.today}"`. */
type Bound<T> = T | string;

interface Shared {
  /** Drawn only while this path has something: not false, null, 0, "" or an empty list. `!` turns it. */
  when?: string;
}

/** A block as a bot writes it. */
export type WidgetBlock = Shared &
  (
    | {
        type: "column" | "row";
        items: WidgetBlock[];
        gap?: WidgetGap;
        align?: WidgetAlign;
        /** On a soft fill of its own. */
        card?: true;
      }
    | { type: "grid"; columns: number; items: WidgetBlock[]; gap?: WidgetGap }
    /** Takes the room left over, so what is after it goes to the other end. */
    | { type: "space" }
    | { type: "line" }
    | {
        type: "text";
        text: string;
        style?: WidgetTextStyle;
        tone?: Bound<WidgetTone>;
        lines?: number;
      }
    | { type: "icon"; icon: Bound<WidgetIcon>; tone?: Bound<WidgetTone>; large?: true }
    | {
        type: "meter";
        value?: Bound<number>;
        /** In place of a value: it fills by itself from the one time to the other. */
        from?: string;
        to?: string;
        max?: Bound<number>;
        /** `steps`: a bar in `max` parts, such as the stops of a parcel. */
        shape?: "bar" | "ring" | "steps";
        /** In the ring's middle. */
        text?: string;
        tone?: Bound<WidgetTone>;
      }
    | {
        type: "chart";
        /** `dots`: a square for each day, darker for more, in columns of seven. */
        kind?: "line" | "bars" | "dots";
        /** Pairs of a label and a number, oldest first, or a path to them. */
        points: string | [string, number][];
        tone?: Bound<WidgetTone>;
        /** Words at the first and last point. */
        ends?: true;
      }
    | {
        type: "list";
        /** A path to the rows. Inside `row`, a path starts at the row itself. */
        each: string;
        row: WidgetBlock;
        max?: number;
        gap?: WidgetGap;
        /** Said when there are none. */
        empty?: string;
      }
    /** `at`: milliseconds since 1970, or an ISO 8601 time with its zone. */
    | {
        type: "time";
        at: Bound<number>;
        show: WidgetTime;
        style?: WidgetTextStyle;
        tone?: Bound<WidgetTone>;
      }
    /** Opens the chat with `say` written and not sent. Only medium and large: elsewhere iOS has one tap. */
    | { type: "button"; text: string; say: string; icon?: Bound<WidgetIcon> }
  );

export interface WidgetDesign {
  name: string;
  tint?: WidgetTint;
  fill?: WidgetFill;
  /** A layout for each size it can be. `inline` is one line of text beside the clock. */
  sizes: Partial<Record<WidgetSize, WidgetBlock>>;
  /** After so many minutes without new values the widget says how old they are. */
  freshMinutes?: number;
}

export interface WidgetData {
  values: WidgetValues;
  /** Values that take over at a later time, each laid over `values`, the earliest first. */
  later?: { at: number; values: WidgetValues }[];
}

/** A block as it is drawn: every path filled in, every choice made. */
export type ShownBlock =
  | {
      type: "column" | "row";
      items: ShownBlock[];
      gap: WidgetGap;
      align: WidgetAlign;
      card?: true;
      /** The rows of a list: they take more room when there is some. */
      list?: true;
      /** Every row is a row that starts with a time or a short word: those share a column's width. */
      leads?: true;
    }
  | { type: "grid"; columns: number; items: ShownBlock[]; gap: WidgetGap }
  | { type: "space" }
  | { type: "line" }
  | { type: "text"; text: string; style: WidgetTextStyle; tone: WidgetTone; lines: number }
  /** `symbol`: its SF Symbol. */
  | { type: "icon"; icon: WidgetIcon; symbol: string; tone: WidgetTone; large?: true }
  /** `part` of 1. */
  | {
      type: "meter";
      part: number;
      /** What the part is at any moment, in place of `part`. */
      span?: { from: number; to: number };
      shape: "bar" | "ring";
      /** How many parts the bar is in. */
      steps?: number;
      text?: string;
      tone: WidgetTone;
    }
  | {
      type: "chart";
      kind: "line" | "bars" | "dots";
      points: { label: string; value: number }[];
      tone: WidgetTone;
      ends?: true;
    }
  | { type: "time"; at: number; show: WidgetTime; style: WidgetTextStyle; tone: WidgetTone }
  | { type: "button"; text: string; say: string; icon?: WidgetIcon; symbol?: string };

export interface ShownMoment {
  /** Drawn from then on; the first from the update itself. */
  at: number;
  sizes: Partial<Record<WidgetSize, ShownBlock>>;
}

export interface ShownWidget {
  name: string;
  tint: WidgetTint;
  fill: WidgetFill;
  /** When its values were written. */
  asOf: number;
  /** From then on the widget says how old it is. Absent: it never does. */
  staleAt?: number;
  moments: ShownMoment[];
}

const WHOLE = /^\{([^{}]+)\}$/;
const PATHS = /\{([^{}]+)\}/g;
const PATH = /^[A-Za-z_][\w-]*(\.([A-Za-z_][\w-]*|\d{1,3}))*$/;

const isValues = (value: unknown): value is WidgetValues =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What `path` names in the row, and else in the widget's own values. */
function read(path: string, scopes: readonly WidgetValues[]): WidgetValue | undefined {
  for (const scope of scopes) {
    let value: WidgetValue | undefined = scope;
    for (const key of path.split(".")) {
      if (Array.isArray(value)) value = value[Number(key)];
      else if (isValues(value) && Object.hasOwn(value, key)) value = value[key];
      else {
        value = undefined;
        break;
      }
    }
    if (value !== undefined) return value;
  }
  return undefined;
}

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const words = (value: WidgetValue | undefined): string =>
  typeof value === "number"
    ? numberFormat.format(value)
    : typeof value === "string"
      ? value
      : typeof value === "boolean"
        ? value
          ? "Yes"
          : "No"
        : "–";

const has = (value: WidgetValue | undefined): boolean =>
  Array.isArray(value) ? value.length > 0 : Boolean(value);

/** A mistake in a design or its values, said so that the bot that wrote it can put it right. */
export class WidgetProblem extends Error {}

const fail = (where: string, what: string): never => {
  throw new WidgetProblem(`${where}: ${what}`);
};

function fill(
  text: unknown,
  scopes: readonly WidgetValues[],
  where: string,
  button?: "label" | "say",
): string {
  if (typeof text !== "string") return fail(where, "needs words.");
  function clean(part: string) {
    if (button && WIDGET_BUTTON_CONTROLS.test(part))
      return fail(where, "needs button words without control characters.");
    return part.replace(/\s+/g, " ");
  }
  const letters: string[] = [];
  let space = false;
  function append(part: string) {
    for (const letter of part) {
      if (letter === " ") {
        space = letters.length > 0;
        continue;
      }
      if (space) letters.push(" ");
      space = false;
      letters.push(letter);
      if (letters.length > WIDGET_TEXT_MAX_CHARS) break;
    }
  }
  // A repeated path can otherwise expand a small design into millions of characters.
  const values = new Map<string, string>();
  let start = 0;
  for (const match of text.matchAll(PATHS)) {
    append(clean(text.slice(start, match.index)));
    if (letters.length > WIDGET_TEXT_MAX_CHARS) break;
    const path = match[1]!.trim();
    let value = values.get(path);
    if (value === undefined) {
      value = clean(words(read(path, scopes)));
      values.set(path, value);
    }
    append(value);
    if (letters.length > WIDGET_TEXT_MAX_CHARS) break;
    start = match.index + match[0].length;
  }
  if (letters.length <= WIDGET_TEXT_MAX_CHARS) append(clean(text.slice(start)));
  if (button === "say" && letters.length > WIDGET_TEXT_MAX_CHARS)
    return fail(where, `is over ${WIDGET_TEXT_MAX_CHARS} letters with its values in it.`);
  return letters.length > WIDGET_TEXT_MAX_CHARS
    ? `${letters.slice(0, WIDGET_TEXT_MAX_CHARS - 1).join("")}…`
    : letters.join("");
}

/** A value given whole: itself, or what its path names. */
function given(value: unknown, scopes: readonly WidgetValues[]): unknown {
  const path = typeof value === "string" ? WHOLE.exec(value)?.[1] : undefined;
  return path === undefined ? value : read(path.trim(), scopes);
}

function oneOf<T extends string>(
  value: unknown,
  options: readonly T[],
  otherwise: T,
  where: string,
): T {
  if (value === undefined || value === null) return otherwise;
  return options.includes(value as T)
    ? (value as T)
    : fail(where, `"${String(value)}" isn't one of ${options.join(", ")}.`);
}

function numberOf(value: unknown, where: string): number {
  const number =
    typeof value === "string" && value.trim() !== "" ? Number(value) : (value as number);
  if (typeof number === "number" && Math.abs(number) > Number.MAX_SAFE_INTEGER)
    fail(where, "is too large. Use a smaller number.");
  return typeof number === "number" && Number.isFinite(number)
    ? number
    : fail(where, `needs a number, and has ${JSON.stringify(value) ?? "nothing"}.`);
}

/** A moment: milliseconds since 1970, or an ISO 8601 time that says its zone. */
export function widgetMoment(value: unknown, where: string): number {
  if (typeof value === "number" && value > 1e11 && value <= 8.64e15) return value;
  if (typeof value === "string" && /T.*(Z|[+-]\d\d:?\d\d)$/.test(value)) {
    const at = Date.parse(value);
    if (Number.isFinite(at)) return at;
  }
  return fail(
    where,
    `needs a time such as "2027-01-05T09:30:00-05:00", and has ${JSON.stringify(value) ?? "nothing"}.`,
  );
}

/** The styles that are too large for the Lock Screen's places draw as the next smaller one there. */
const LOCK: ReadonlySet<WidgetSize> = new Set(["circular", "rectangular", "inline"]);

function show(
  block: WidgetBlock,
  scopes: readonly WidgetValues[],
  size: WidgetSize,
  where: string,
  count: { blocks: number },
  depth = 0,
): ShownBlock | null {
  if (!isValues(block as unknown)) return fail(where, "needs a block with a type.");
  if (depth > MAX_WIDGET_DEPTH) return fail(where, `is more than ${MAX_WIDGET_DEPTH} blocks deep.`);
  if (block.when !== undefined) {
    if (typeof block.when !== "string") return fail(`${where}.when`, "needs a path.");
    const not = block.when.startsWith("!");
    const path = block.when.replace(/^!/, "").replace(WHOLE, "$1").trim();
    if (has(read(path, scopes)) === not) return null;
  }
  count.blocks += 1;
  if (count.blocks > MAX_WIDGET_BLOCKS)
    return fail(where, `makes more than ${MAX_WIDGET_BLOCKS} blocks. Show fewer rows.`);
  const at = `${where}.${block.type}`;
  const tone = (otherwise: WidgetTone = "plain") =>
    oneOf(
      given("tone" in block ? block.tone : undefined, scopes),
      WIDGET_TONES,
      otherwise,
      `${at}.tone`,
    );
  const gap = (otherwise: WidgetGap) =>
    oneOf("gap" in block ? block.gap : undefined, WIDGET_GAPS, otherwise, `${at}.gap`);
  const all = (items: WidgetBlock[], under = scopes) => {
    if (!Array.isArray(items)) return fail(`${at}.items`, "needs a list of blocks.");
    return items.flatMap((item, index) => {
      const shown = show(item, under, size, `${at}[${index}]`, count, depth + 1);
      return shown === null ? [] : [shown];
    });
  };
  switch (block.type) {
    case "column":
    case "row":
      return {
        type: block.type,
        items: all(block.items),
        gap: gap("small"),
        align: oneOf(
          block.align,
          WIDGET_ALIGNS,
          block.type === "row" ? "center" : "start",
          `${at}.align`,
        ),
        ...(block.card === true && { card: true as const }),
      };
    case "grid": {
      const columns = numberOf(block.columns, `${at}.columns`);
      if (![2, 3, 4].includes(columns)) return fail(`${at}.columns`, "needs 2, 3 or 4.");
      return { type: "grid", columns, items: all(block.items), gap: gap("small") };
    }
    case "space":
    case "line":
      return { type: block.type };
    case "text": {
      return {
        type: "text",
        text: fill(block.text, scopes, `${at}.text`),
        style: oneOf(block.style, WIDGET_TEXT_STYLES, "body", `${at}.style`),
        tone: tone(block.style === "note" || block.style === "label" ? "quiet" : "plain"),
        lines: Math.min(6, Math.max(1, Math.floor(numberOf(block.lines ?? 1, `${at}.lines`)))),
      };
    }
    case "icon": {
      const name = given(block.icon, scopes);
      const icon = oneOf(name, Object.keys(WIDGET_ICONS) as WidgetIcon[], "sparkle", `${at}.icon`);
      return {
        type: "icon",
        icon,
        symbol: WIDGET_ICONS[icon],
        tone: tone("tint"),
        ...(block.large === true && { large: true as const }),
      };
    }
    case "meter": {
      const timed = block.from !== undefined || block.to !== undefined;
      const span = timed && {
        from: widgetMoment(given(block.from, scopes), `${at}.from`),
        to: widgetMoment(given(block.to, scopes), `${at}.to`),
      };
      if (span && span.to <= span.from) return fail(`${at}.to`, "has to be after from.");
      const value = span ? 0 : numberOf(given(block.value, scopes), `${at}.value`);
      const max = block.max === undefined ? 1 : numberOf(given(block.max, scopes), `${at}.max`);
      const shape = oneOf(
        block.shape,
        ["bar", "ring", "steps"],
        size === "circular" ? "ring" : "bar",
        `${at}.shape`,
      );
      return {
        type: "meter",
        part: max > 0 ? Math.min(1, Math.max(0, value / max)) : 0,
        ...(span && { span }),
        shape: shape === "ring" ? "ring" : "bar",
        ...(shape === "steps" && {
          steps: Math.min(MAX_WIDGET_STEPS, Math.max(1, Math.round(max))),
        }),
        ...(block.text !== undefined && { text: fill(block.text, scopes, `${at}.text`) }),
        tone: tone("tint"),
      };
    }
    case "chart": {
      const points = given(block.points, scopes);
      if (!Array.isArray(points))
        return fail(`${at}.points`, 'needs pairs such as ["Mon", 42], oldest first.');
      return {
        type: "chart",
        kind: oneOf(block.kind, ["line", "bars", "dots"], "line", `${at}.kind`),
        points: points.slice(-MAX_WIDGET_POINTS).map((point, index) =>
          Array.isArray(point)
            ? {
                label: words(point[0]),
                value: numberOf(point[1], `${at}.points[${index}]`),
              }
            : { label: "", value: numberOf(point, `${at}.points[${index}]`) },
        ),
        tone: tone("tint"),
        ...(block.ends === true && { ends: true as const }),
      };
    }
    case "list": {
      const rows = given(
        WHOLE.test(String(block.each)) ? block.each : `{${String(block.each)}}`,
        scopes,
      );
      if (rows !== undefined && rows !== null && !Array.isArray(rows))
        return fail(`${at}.each`, `"${block.each}" isn't a list in the values.`);
      const shown = ((rows as WidgetValue[] | null | undefined) ?? [])
        .slice(
          0,
          Math.min(
            MAX_WIDGET_ROWS,
            Math.max(1, numberOf(block.max ?? MAX_WIDGET_ROWS, `${at}.max`)),
          ),
        )
        .flatMap((row, index) => {
          const under = [isValues(row) ? row : { it: row }, ...scopes];
          const each = show(block.row, under, size, `${at}[${index}]`, count, depth + 1);
          return each === null ? [] : [each];
        });
      if (shown.length === 0)
        return block.empty === undefined
          ? null
          : {
              type: "text",
              text: fill(block.empty, scopes, `${at}.empty`),
              style: "note",
              tone: "quiet",
              lines: 2,
            };
      return {
        type: "column",
        items: shown,
        gap: gap("small"),
        align: "start",
        list: true,
        ...(shown.every(leads) && { leads: true as const }),
      };
    }
    case "time":
      return {
        type: "time",
        at: widgetMoment(given(block.at, scopes), `${at}.at`),
        show: oneOf(block.show, WIDGET_TIMES, "left", `${at}.show`),
        style: oneOf(block.style, WIDGET_TEXT_STYLES, "body", `${at}.style`),
        tone: tone(block.style === "note" || block.style === "label" ? "quiet" : "plain"),
      };
    case "button": {
      if (size !== "medium" && size !== "large")
        return fail(at, `is for medium and large. A tap on a ${size} widget opens the chat.`);
      const text = fill(block.text, scopes, `${at}.text`, "label");
      const say = fill(block.say, scopes, `${at}.say`, "say");
      if (text === "" || say === "") return fail(at, "needs words on it and words to say.");
      const icon =
        block.icon === undefined
          ? undefined
          : oneOf(
              given(block.icon, scopes),
              Object.keys(WIDGET_ICONS) as WidgetIcon[],
              "sparkle",
              `${at}.icon`,
            );
      return { type: "button", text, say, ...(icon && { icon, symbol: WIDGET_ICONS[icon] }) };
    }
    default:
      return fail(where, `"${String((block as { type?: unknown }).type)}" isn't a kind of block.`);
  }
}

/** Every `{path}` in the design has the shape of one, so a slip is said and never shown. */
function checkPaths(value: unknown, where: string): void {
  if (typeof value === "string") {
    for (const [, path] of value.matchAll(PATHS))
      if (!PATH.test(path!.trim()))
        fail(where, `{${path}} isn't a path such as {today.total}. A path does no sums.`);
  } else if (Array.isArray(value))
    value.forEach((each, index) => checkPaths(each, `${where}[${index}]`));
  else if (isValues(value))
    for (const [key, each] of Object.entries(value)) checkPaths(each, `${where}.${key}`);
}

/** Laid over: a group key by key, anything else in place of what was there. */
function over(under: WidgetValues, values: WidgetValues): WidgetValues {
  const both: WidgetValues = { ...under };
  for (const [key, value] of Object.entries(values)) {
    const before = both[key];
    both[key] = isValues(value) && isValues(before) ? over(before, value) : value;
  }
  return both;
}

/**
 * The widget as it is drawn, now and at each later moment. Throws a `WidgetProblem` that says where
 * the design or its values are wrong; what it gives back can always be drawn.
 */
export function showWidget(
  design: WidgetDesign,
  data: WidgetData,
  asOf: number,
  appDays: WidgetData["later"] = [],
): ShownWidget {
  const name = typeof design.name === "string" ? design.name.trim() : "";
  if (name === "" || Array.from(name).length > WIDGET_NAME_MAX_CHARS)
    fail("name", `needs 1 to ${WIDGET_NAME_MAX_CHARS} letters.`);
  if (utf8Length(JSON.stringify(design)) > MAX_WIDGET_DESIGN_BYTES)
    fail("design", `is over ${MAX_WIDGET_DESIGN_BYTES / 1024} KB.`);
  // Each day the engine computes can repeat the entire chart. The bot's own timeline still counts together.
  if (
    utf8Length(JSON.stringify(data)) > MAX_WIDGET_DATA_BYTES ||
    appDays.some((day) => utf8Length(JSON.stringify(day)) > MAX_WIDGET_DATA_BYTES)
  )
    fail("values", `are over ${MAX_WIDGET_DATA_BYTES / 1024} KB. Keep only what is shown.`);
  if (!isValues(data.values)) fail("values", "needs an object.");
  const sizes = WIDGET_SIZES.filter(
    (size) => isValues(design.sizes) && design.sizes[size] !== undefined,
  );
  if (sizes.length === 0) fail("sizes", `needs a layout for one of ${WIDGET_SIZES.join(", ")}.`);
  for (const key of Object.keys(design.sizes))
    if (!(WIDGET_SIZES as readonly string[]).includes(key))
      fail(`sizes.${key}`, `isn't one of ${WIDGET_SIZES.join(", ")}.`);
  checkPaths(design.sizes, "sizes");
  if (data.later !== undefined && !Array.isArray(data.later)) fail("later", "needs a list.");
  const later = [...(data.later ?? []), ...appDays]
    .map((each: unknown, index) => {
      const where = `later[${index}]`;
      if (!isValues(each) || !isValues(each.values)) return fail(where, "needs at and values.");
      return { values: each.values, at: widgetMoment(each.at, `${where}.at`) };
    })
    .sort((a, b) => a.at - b.at);
  if (later.length > MAX_WIDGET_MOMENTS)
    fail("later", `has more than ${MAX_WIDGET_MOMENTS} moments.`);
  let values = data.values;
  const staleAt =
    design.freshMinutes === undefined
      ? undefined
      : asOf + Math.max(5, numberOf(design.freshMinutes, "freshMinutes")) * 60_000;
  if (staleAt !== undefined && staleAt > 8.64e15)
    fail("freshMinutes", "is too long. Use fewer minutes.");
  const moment = (at: number): ShownMoment => ({
    at,
    sizes: Object.fromEntries(
      sizes.flatMap((size) => {
        const block = show(design.sizes[size]!, [values], size, `sizes.${size}`, { blocks: 0 });
        if (block === null) return [];
        if (size === "inline" && block.type !== "text" && block.type !== "time")
          return fail("sizes.inline", "is one line: a text or a time.");
        return [[size, LOCK.has(size) ? smaller(block) : block]];
      }),
    ),
  });
  const moments = [moment(asOf)];
  for (const each of later) {
    values = over(values, each.values);
    // One already past is in force now.
    if (each.at <= asOf) moments[0] = moment(asOf);
    else moments.push(moment(each.at));
  }
  return {
    name,
    tint: oneOf<WidgetTint>(design.tint, WIDGET_TINTS, "green", "tint"),
    fill: oneOf(design.fill, WIDGET_FILLS, "soft", "fill"),
    asOf,
    ...(staleAt !== undefined && { staleAt }),
    moments,
  };
}

/** How full a meter is at a moment. */
export const widgetPart = (
  { part, span }: Extract<ShownBlock, { type: "meter" }>,
  now: number,
): number => (span ? Math.min(1, Math.max(0, (now - span.from) / (span.to - span.from))) : part);

function leads(row: ShownBlock): boolean {
  if (row.type !== "row" || row.card || row.items.length < 2) return false;
  const first = row.items[0]!;
  return first.type === "time" || (first.type === "text" && Array.from(first.text).length <= 8);
}

function smaller(block: ShownBlock): ShownBlock {
  if ("items" in block) return { ...block, items: block.items.map(smaller) };
  return "style" in block && ["hero", "figure", "headline"].includes(block.style)
    ? { ...block, style: "title" }
    : block;
}

/** Widget calls keep the id before the name in the recorded title so replacing a widget can't redirect its card. */
export function widgetCall(title: string) {
  const match = /^\[([^\]]+)\] (.+)$/s.exec(title);
  return { id: match?.[1], name: match?.[2] ?? title };
}
