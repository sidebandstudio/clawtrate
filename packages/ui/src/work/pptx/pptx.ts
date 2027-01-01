// A presentation a bot hands over, read into slides of plain kinds (F-652): each slide's text boxes,
// pictures and tables at their places and sizes as shares of the slide, its plain background and
// its notes. A placeholder that gives no place of its own takes its layout's, then its master's;
// so do its text sizes, its bullets and its text's colour. Each slide's colours come from its
// layout's master, through that master's theme and its map of colour names onto it. It goes
// through the Word document's zip and XML readers and their bounds. Nothing is fetched, followed
// or run: not a linked picture, a video or sound, a chart, an embedded object, a macro or an
// animation.
//
// Every number the file gives (places, sizes, levels, text sizes, colours, scales) is a whole
// number within its range before it is used (`intIn`), and every place and size is clamped to
// the slide.

import {
  MAX_PICTURE_BYTES,
  MAX_PPTX_CHARS,
  MAX_PPTX_GROUP_NESTING,
  MAX_PPTX_PICTURES,
  MAX_PPTX_SHAPES,
  MAX_PPTX_SLIDES,
  pictureTypeOf,
} from "@clawtrate/core";
import { formatNumber, intIn, resolveTarget, type DocxPicture } from "../docx/docx.ts";
import { elements, parseXml, xmlText, XmlRefused, type XmlNode } from "../docx/xml.ts";
import { openZip, ZipRefused, type Zip } from "../docx/zip.ts";

export type Run = {
  text: string;
  /** The text's size as a share of the slide's width. */
  size: number;
  color: string;
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
};
export type Para = {
  runs: Run[];
  level: number;
  bullet: string | null;
  align: "left" | "center" | "right";
};
/** A place on the slide, each a share of its width or height, within the slide. */
export type Place = { x: number; y: number; w: number; h: number };
export type Shape =
  | (Place & {
      kind: "text";
      paras: Para[];
      anchor: "top" | "middle" | "bottom";
      fill: string | null;
      /** Its insets, as shares of the slide's width and height. */
      inset: { x: number; y: number };
    })
  | (Place & { kind: "picture"; picture: number; alt: string })
  | (Place & { kind: "table"; rows: string[][]; size: number; color: string });
export type Slide = { shapes: Shape[]; background: string; notes: string[] };
export type PptxLeft =
  | "animations"
  | "charts"
  | "diagrams"
  | "media"
  | "objects"
  | "fonts"
  | "macros";
export type Deck = {
  /** The slide's width over its height. */
  aspect: number;
  slides: Slide[];
  /** Every slide the deck lists, drawn or not. */
  totalSlides: number;
  pictures: Array<DocxPicture | null>;
  left: PptxLeft[];
  /** Past a slide's shapes, the deck's text or its pictures: some of it isn't drawn. */
  cut: boolean;
};

/** A presentation that can't be read at all. */
export class PptxUnreadable extends Error {}

const EMU_MAX = 2_147_483_647;
/** The slide sizes the file may give, in EMU: 1 inch to 56 inches, as the format allows. */
const SLIDE_MIN = 914_400;
const SLIDE_MAX = 51_206_400;
const DEFAULT_SIZE = { cx: 12_192_000, cy: 6_858_000 };
/** One point, in EMU. */
const POINT = 12_700;
const WHITE = "#ffffff";
const BLACK = "#1a1a1a";

const local = (name: string) => name.slice(name.indexOf(":") + 1);
const kids = (node: XmlNode | undefined, name: string) =>
  node ? elements(node).filter((each) => local(each.name) === name) : [];
const kid = (node: XmlNode | undefined, name: string) => kids(node, name)[0];
const relKind = (type: string) => type.slice(type.lastIndexOf("/") + 1);
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** A run's text: the strings of its `t` elements. */
const textOfRun = (run: XmlNode) =>
  kids(run, "t")
    .map((t) => t.children.filter((c): c is string => typeof c === "string").join(""))
    .join("");

/** A paragraph's text where only its words are drawn: its runs, fields and line breaks. */
const textOfParagraph = (p: XmlNode) =>
  elements(p)
    .map((each) => {
      const name = local(each.name);
      if (name === "br") return "\n";
      return name === "r" || name === "fld" ? textOfRun(each) : "";
    })
    .join("");

/** The first element named `name` at any depth under `node`. */
function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
  for (const each of node?.children ?? []) {
    if (typeof each === "string") continue;
    if (local(each.name) === name) return each;
    const deeper = find(each, name);
    if (deeper) return deeper;
  }
  return undefined;
}

// Colours -------------------------------------------------------------------------------------

/** A colour as `#rrggbb`, from six hex digits; null for anything else. */
const hex = (value: string | undefined) =>
  value !== undefined && /^[0-9A-Fa-f]{6}$/.test(value) ? `#${value.toLowerCase()}` : null;

function luminance(color: string): number {
  const channel = (at: number) => {
    const c = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** How far apart two colours are to read, as WCAG counts it. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * The file's colour for text on `background` where it reads; else the app's near black or white,
 * whichever reads; else, on a middle grey neither reaches, pure black or white, whichever reads
 * better.
 */
export function readable(color: string | null, background: string): string {
  if (color && contrast(color, background) >= 4.5) return color;
  const reads = [BLACK, WHITE].filter((each) => contrast(each, background) >= 4.5);
  if (reads.length)
    return reads.reduce((a, b) => (contrast(b, background) > contrast(a, background) ? b : a));
  return contrast("#000000", background) >= contrast(WHITE, background) ? "#000000" : WHITE;
}

type Theme = { colors: Map<string, string>; map: Map<string, string> };

/** A colour element's colour: an RGB value, a system colour's last value, or a theme colour. */
function colorOf(node: XmlNode | undefined, theme: Theme): string | null {
  if (!node) return null;
  const srgb = kid(node, "srgbClr");
  if (srgb) return hex(srgb.attrs.val);
  const sys = kid(node, "sysClr");
  if (sys) return hex(sys.attrs.lastClr);
  const scheme = kid(node, "schemeClr");
  if (scheme) {
    const name = scheme.attrs.val ?? "";
    return theme.colors.get(theme.map.get(name) ?? name) ?? null;
  }
  return null;
}

/** A fill's one colour: a solid fill, or a gradient's first stop. */
function fillOf(node: XmlNode | undefined, theme: Theme): string | null {
  if (!node) return null;
  const solid = kid(node, "solidFill");
  if (solid) return colorOf(solid, theme);
  const gradient = kid(node, "gradFill");
  const stop = kid(kid(gradient, "gsLst"), "gs");
  return stop ? colorOf(stop, theme) : null;
}

// Places ---------------------------------------------------------------------------------------

type Box = { x: number; y: number; cx: number; cy: number };
/** How a group's children's coordinates become the slide's. */
type Frame = (box: Box) => Box;

const emu = (value: string | undefined) => intIn(value, -EMU_MAX, EMU_MAX);

/** An `xfrm`'s box, in EMU, when it gives a whole one. */
function boxOf(xfrm: XmlNode | undefined): Box | null {
  const off = kid(xfrm, "off");
  const ext = kid(xfrm, "ext");
  const x = emu(off?.attrs.x);
  const y = emu(off?.attrs.y);
  const cx = intIn(ext?.attrs.cx, 0, EMU_MAX);
  const cy = intIn(ext?.attrs.cy, 0, EMU_MAX);
  return x === null || y === null || cx === null || cy === null ? null : { x, y, cx, cy };
}

/** A box on the slide as shares of it, clamped to it. */
function placeOf(box: Box, size: { cx: number; cy: number }): Place {
  const x = clamp(box.x / size.cx, 0, 1);
  const y = clamp(box.y / size.cy, 0, 1);
  return {
    x,
    y,
    w: clamp((box.x + box.cx) / size.cx, 0, 1) - x,
    h: clamp((box.y + box.cy) / size.cy, 0, 1) - y,
  };
}

/** A group's frame: its children's box (`chOff`, `chExt`) mapped onto its own, inside `outer`. */
function groupFrame(xfrm: XmlNode | undefined, outer: Frame): Frame {
  const own = boxOf(xfrm);
  const chOff = kid(xfrm, "chOff");
  const chExt = kid(xfrm, "chExt");
  const ox = emu(chOff?.attrs.x) ?? 0;
  const oy = emu(chOff?.attrs.y) ?? 0;
  const ow = intIn(chExt?.attrs.cx, 1, EMU_MAX);
  const oh = intIn(chExt?.attrs.cy, 1, EMU_MAX);
  if (!own || ow === null || oh === null) return outer;
  const sx = own.cx / ow;
  const sy = own.cy / oh;
  return (box) =>
    outer({
      x: own.x + (box.x - ox) * sx,
      y: own.y + (box.y - oy) * sy,
      cx: box.cx * sx,
      cy: box.cy * sy,
    });
}

// Text -----------------------------------------------------------------------------------------

/** What a placeholder's text takes from where it is defined: list styles and its kind. */
type Inherited = {
  boxes: Array<Box | null>;
  styles: XmlNode[];
  bodyPr: XmlNode[];
  kind: "title" | "body" | "other";
  ph: boolean;
};

/** What a master gives the slides drawn through it: its theme and colour map, its text styles. */
type Look = { theme: Theme; styles: Record<Inherited["kind"], XmlNode[]> };

const BULLETS = ["•", "–", "•", "–", "•", "–", "•", "–", "•"];

/** A number in an auto-numbered list's scheme. */
function autoNumber(n: number, scheme: string): string {
  const [, kind, letter] = /^(alpha|roman)([LU])c/.exec(scheme) ?? [];
  const format = `${letter === "U" ? "upper" : "lower"}${kind === "roman" ? "Roman" : "Letter"}`;
  const base = formatNumber(n, kind ? format : "decimal");
  return scheme.endsWith("ParenR")
    ? `${base})`
    : scheme.endsWith("ParenBoth")
      ? `(${base})`
      : `${base}.`;
}

/** The first level properties (`lvlNpPr`) found, in order, across list styles. */
function levelProps(styles: XmlNode[], level: number): XmlNode[] {
  return styles.flatMap((style) => kids(style, `lvl${level + 1}pPr`));
}

class Reader {
  chars = 0;
  cut = false;
  pictureTargets: string[] = [];
  left = new Set<PptxLeft>();
  private readonly cache = new Map<string, Promise<XmlNode | null>>();
  private readonly relCache = new Map<string, Promise<Map<string, Rel>>>();
  private readonly lookCache = new Map<string | null, Promise<Look>>();
  private readonly zip: Zip;
  readonly size: { cx: number; cy: number };
  /** The theme the presentation links, for a master that links none. */
  private readonly presentationTheme: string | null;

  constructor(zip: Zip, size: { cx: number; cy: number }, presentationTheme: string | null) {
    this.zip = zip;
    this.size = size;
    this.presentationTheme = presentationTheme;
  }

  part(name: string): Promise<XmlNode | null> {
    let read = this.cache.get(name);
    if (!read) {
      read = partOf(this.zip, name);
      this.cache.set(name, read);
    }
    return read;
  }

  rels(part: string): Promise<Map<string, Rel>> {
    let read = this.relCache.get(part);
    if (!read) {
      read = relsOf(this.zip, part);
      this.relCache.set(part, read);
    }
    return read;
  }

  /**
   * What the master at `masterPart` gives its slides, read once for each master: its theme's
   * colours (the theme it links, else the presentation's), its map of names onto them, else the
   * usual one, and its text styles.
   */
  look(masterPart: string | null): Promise<Look> {
    let read = this.lookCache.get(masterPart);
    if (!read) {
      read = this.readLook(masterPart);
      this.lookCache.set(masterPart, read);
    }
    return read;
  }

  private async readLook(masterPart: string | null): Promise<Look> {
    const master = masterPart ? await this.part(masterPart) : null;
    // The theme only gives colours. The master's links or a theme the file refuses (past a bound,
    // not text, or XML not read here) are read as absent, as missing ones are, and its slides are
    // still drawn. The refusal stays with that part's own read, wherever else it is read.
    const own = masterPart
      ? relOf(await orAbsent(this.rels(masterPart), new Map<string, Rel>()), "theme")
      : undefined;
    const themePart = own ? resolveTarget(masterPart!, own.target) : this.presentationTheme;
    const themeRoot = themePart ? await orAbsent(this.part(themePart), null) : null;
    const colors = new Map<string, string>();
    const scheme = find(themeRoot ?? undefined, "clrScheme");
    for (const each of scheme ? elements(scheme) : []) {
      const color = colorOf(each, { colors: new Map(), map: new Map() });
      if (color) colors.set(local(each.name), color);
    }
    const theme: Theme = { colors, map: new Map() };
    const clrMap = kid(master ?? undefined, "clrMap");
    for (const [name, value] of Object.entries(clrMap?.attrs ?? {})) theme.map.set(name, value);
    if (!theme.map.size)
      for (const [name, value] of [
        ["bg1", "lt1"],
        ["tx1", "dk1"],
        ["bg2", "lt2"],
        ["tx2", "dk2"],
      ])
        theme.map.set(name!, value!);
    const styles = kid(master ?? undefined, "txStyles");
    return {
      theme,
      styles: {
        title: kids(styles, "titleStyle"),
        body: kids(styles, "bodyStyle"),
        other: kids(styles, "otherStyle"),
      },
    };
  }

  /**
   * Room for `n` more units of what the worker hands the page; past the bound, the deck is cut.
   * Every object it posts costs one (a slide, a shape, a paragraph, a line break, a table row or
   * cell, a note), and every character of text one more (runs, bullets, cells, notes, a
   * picture's text): one budget, `MAX_PPTX_CHARS`, for the whole deck.
   */
  count(n: number): boolean {
    if (this.cut) return false;
    if (this.chars + n > MAX_PPTX_CHARS) {
      this.cut = true;
      return false;
    }
    this.chars += n;
    return true;
  }

  /** `text` counted against the deck's budget: as much of it as there is room for. */
  charge(text: string): string {
    if (this.cut || text === "") return "";
    if (this.chars + text.length > MAX_PPTX_CHARS) {
      this.cut = true;
      text = text.slice(0, MAX_PPTX_CHARS - this.chars);
    }
    this.chars += text.length;
    return text;
  }

  /**
   * The paragraphs of a text body, their sizes, bullets and colours resolved through `from` and
   * the slide's master's `look`.
   */
  paras(txBody: XmlNode | undefined, from: Inherited, background: string, look: Look): Para[] {
    const own = kids(txBody, "lstStyle");
    const styles = [...own, ...from.styles, ...look.styles[from.kind]];
    const bodyPrs = [kid(txBody, "bodyPr"), ...from.bodyPr].filter(Boolean) as XmlNode[];
    const scaleAttr = bodyPrs
      .map((each) => kid(each, "normAutofit")?.attrs.fontScale)
      .find((value) => value !== undefined);
    const scale = (intIn(scaleAttr ?? "100000", 1_000, 100_000) ?? 100_000) / 100_000;
    const counters: number[] = [];
    const lists: string[] = [];
    const out: Para[] = [];
    for (const p of kids(txBody, "p")) {
      // Each paragraph is something drawn, empty or not: it counts as one character.
      if (this.cut || !this.count(1)) break;
      const pPr = kid(p, "pPr");
      const level = intIn(pPr?.attrs.lvl ?? "0", 0, 8) ?? 0;
      const props = [pPr, ...levelProps(styles, level)].filter(Boolean) as XmlNode[];
      const first = <T>(read: (node: XmlNode) => T | undefined): T | undefined => {
        for (const node of props) {
          const value = read(node);
          if (value !== undefined) return value;
        }
        return undefined;
      };
      const defaults = props.map((node) => kid(node, "defRPr")).filter(Boolean) as XmlNode[];
      const sizeOf = (rPr: XmlNode | undefined) => {
        const sz = [rPr, ...defaults]
          .map((each) => intIn(each?.attrs.sz, 100, 400_000))
          .find((value) => value !== null && value !== undefined);
        return ((sz ?? 1_800) / 100) * scale * (POINT / this.size.cx);
      };
      const colorOfRun = (rPr: XmlNode | undefined) => {
        for (const each of [rPr, ...defaults]) {
          const color = fillOf(each, look.theme);
          if (color) return color;
        }
        return look.theme.colors.get(look.theme.map.get("tx1") ?? "dk1") ?? null;
      };
      const runs: Run[] = [];
      for (const r of elements(p)) {
        const name = local(r.name);
        if (name === "br") {
          // A line break is something drawn: it costs one, as a paragraph does.
          if (!this.count(1)) break;
          runs.push({ text: "\n", size: sizeOf(kid(r, "rPr")), color: BLACK });
        }
        if (name !== "r" && name !== "fld") continue;
        const rPr = kid(r, "rPr");
        const text = this.charge(
          kids(r, "t")
            .map((t) => t.children.filter((c): c is string => typeof c === "string").join(""))
            .join(""),
        );
        if (!text) continue;
        const run: Run = {
          text,
          size: sizeOf(rPr),
          color: readable(colorOfRun(rPr), background),
        };
        const on = (attr: string | undefined) => attr === "1" || attr === "true";
        if (
          on(rPr?.attrs.b) ||
          (rPr?.attrs.b === undefined && on(defaults.find((d) => d.attrs.b)?.attrs.b))
        )
          run.bold = true;
        if (on(rPr?.attrs.i)) run.italic = true;
        if (rPr?.attrs.u && rPr.attrs.u !== "none") run.underline = true;
        if (rPr?.attrs.strike && rPr.attrs.strike !== "noStrike") run.strike = true;
        runs.push(run);
      }
      // A bullet: a body placeholder's unless it says none, or any paragraph's own character.
      let bullet: string | null = null;
      const none = first((node) => (kid(node, "buNone") ? true : undefined));
      const char = first((node) => kid(node, "buChar")?.attrs.char);
      const auto = first((node) => kid(node, "buAutoNum")?.attrs);
      for (let deeper = level + 1; deeper < 9; deeper += 1) counters[deeper] = 0;
      if (!none && runs.length) {
        if (auto?.type) {
          const start = intIn(auto.startAt, 1, 32_767) ?? 1;
          // Another start or kind of number is another list.
          const list = `${auto.type} ${start}`;
          if (lists[level] !== list) counters[level] = 0;
          lists[level] = list;
          counters[level] = (counters[level] || start - 1) + 1;
          bullet = autoNumber(counters[level]!, auto.type);
        } else if (char !== undefined || (from.kind === "body" && from.ph)) {
          // A symbol font's private characters draw as nothing here: a plain bullet stands in.
          const code = char?.codePointAt(0) ?? 0;
          bullet =
            char && code >= 0x20 && (code < 0xe000 || code > 0xf8ff)
              ? char
              : (BULLETS[level] ?? "•");
        }
      }
      // A bullet's text is drawn text too.
      if (bullet !== null && !this.count(bullet.length)) bullet = null;
      const algn = first((node) => node.attrs.algn);
      out.push({
        runs,
        level,
        bullet,
        align: algn === "ctr" ? "center" : algn === "r" ? "right" : "left",
      });
    }
    return out;
  }

  /** The shapes of a shape tree, inside `frame`, `depth` groups deep. */
  async shapes(
    tree: XmlNode | undefined,
    frame: Frame,
    depth: number,
    context: {
      rels: Map<string, Rel>;
      part: string;
      layout: XmlNode | null;
      master: XmlNode | null;
      look: Look;
      background: string;
    },
    out: Shape[],
  ): Promise<void> {
    if (depth > MAX_PPTX_GROUP_NESTING) {
      this.cut = true;
      return;
    }
    for (const node of tree ? elements(tree) : []) {
      if (this.cut) return;
      if (out.length >= MAX_PPTX_SHAPES) {
        this.cut = true;
        return;
      }
      switch (local(node.name)) {
        case "sp": {
          const from = inherited(node, context.layout, context.master);
          const own = boxOf(find(kid(node, "spPr"), "xfrm"));
          const box = own ?? from.boxes.find(Boolean) ?? null;
          const txBody = kid(node, "txBody");
          if (!box || !txBody) break;
          // The shape costs one, before its text: a shape of nothing still costs.
          if (!this.count(1)) return;
          // Text reads against its own box's fill where it has one, else the slide's.
          const fill = fillOf(kid(node, "spPr"), context.look.theme);
          const paras = this.paras(txBody, from, fill ?? context.background, context.look);
          if (!paras.some((para) => para.runs.some((run) => run.text.trim()))) break;
          const bodyPr = [kid(txBody, "bodyPr"), ...from.bodyPr].filter(Boolean) as XmlNode[];
          const anchor = bodyPr.map((each) => each.attrs.anchor).find(Boolean);
          const inset = (attr: string, fallback: number, of: number) =>
            (bodyPr
              .map((each) => intIn(each.attrs[attr], 0, EMU_MAX))
              .find((v) => v !== null && v !== undefined) ?? fallback) / of;
          out.push({
            kind: "text",
            ...placeOf(frame(box), this.size),
            paras,
            anchor: anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top",
            fill,
            inset: {
              x: inset("lIns", 91_440, this.size.cx),
              y: inset("tIns", 45_720, this.size.cy),
            },
          });
          break;
        }
        case "pic": {
          const nvPr = find(node, "nvPr");
          if (nvPr && (kid(nvPr, "videoFile") || kid(nvPr, "audioFile") || find(nvPr, "media")))
            this.left.add("media");
          const box =
            boxOf(find(kid(node, "spPr"), "xfrm")) ??
            inherited(node, context.layout, context.master).boxes.find(Boolean) ??
            null;
          const blip = find(node, "blip");
          const rel = context.rels.get(blip?.attrs["r:embed"] ?? "");
          if (!box || !rel || rel.external || relKind(rel.type) !== "image") break;
          if (this.pictureTargets.length >= MAX_PPTX_PICTURES) {
            this.cut = true;
            break;
          }
          if (!this.count(1)) return;
          this.pictureTargets.push(resolveTarget(context.part, rel.target));
          // Its text is drawn text too, for a screen reader and the larger view.
          const alt = this.charge((find(node, "cNvPr")?.attrs.descr ?? "").slice(0, 500));
          out.push({
            kind: "picture",
            ...placeOf(frame(box), this.size),
            picture: this.pictureTargets.length - 1,
            alt,
          });
          break;
        }
        case "grpSp":
          await this.shapes(
            node,
            groupFrame(find(kid(node, "grpSpPr"), "xfrm"), frame),
            depth + 1,
            context,
            out,
          );
          break;
        case "graphicFrame": {
          const data = find(node, "graphicData");
          const uri = data?.attrs.uri ?? "";
          const box = boxOf(kid(node, "xfrm"));
          if (uri.endsWith("/table") && box) {
            if (!this.count(1)) return;
            const cellText = (tc: XmlNode) =>
              kids(kid(tc, "txBody"), "p").map(textOfParagraph).join("\n");
            // Each row and each cell counts as one, empty or not, then a cell's text; past the
            // bound the table ends there.
            const rows: string[][] = [];
            for (const tr of kids(find(data, "tbl"), "tr")) {
              if (!this.count(1)) break;
              const row: string[] = [];
              for (const tc of kids(tr, "tc")) {
                if (!this.count(1)) break;
                row.push(this.charge(cellText(tc)));
              }
              rows.push(row);
              if (this.cut) break;
            }
            const sz = intIn(find(data, "rPr")?.attrs.sz, 100, 400_000) ?? 1_400;
            out.push({
              kind: "table",
              ...placeOf(frame(box), this.size),
              rows,
              size: (sz / 100) * (POINT / this.size.cx),
              color: readable(null, context.background),
            });
          } else if (uri.endsWith("/chart")) this.left.add("charts");
          else if (uri.endsWith("/diagram")) this.left.add("diagrams");
          else this.left.add("objects");
          break;
        }
      }
    }
  }
}

type Rel = { type: string; target: string; external: boolean };

/** A placeholder's kind: what master style its text takes. */
function phKind(type: string | undefined): "title" | "body" | "other" {
  if (type === "title" || type === "ctrTitle") return "title";
  if (type === undefined || type === "body" || type === "obj" || type === "subTitle") return "body";
  return "other";
}

/** The placeholder a shape stands for, in a layout's or master's shape tree. */
function matching(root: XmlNode | null, ph: XmlNode): XmlNode | undefined {
  const tree = find(root ?? undefined, "spTree");
  const all = tree ? collect(tree) : [];
  const idx = ph.attrs.idx;
  const type = ph.attrs.type ?? "body";
  const sameType = (other: XmlNode) => {
    const theirs = other.attrs.type ?? "body";
    return theirs === type || (phKind(theirs) === "title" && phKind(type) === "title");
  };
  const byIdx =
    idx !== undefined ? all.find((each) => find(each, "ph")?.attrs.idx === idx) : undefined;
  return (
    byIdx ??
    all.find((each) => {
      const other = find(each, "ph");
      return other ? sameType(other) : false;
    })
  );
}

/** Every shape with a placeholder in a tree, groups' too. */
function collect(tree: XmlNode, depth = 0): XmlNode[] {
  if (depth > MAX_PPTX_GROUP_NESTING) return [];
  return elements(tree).flatMap((each) => {
    const name = local(each.name);
    if (name === "grpSp") return collect(each, depth + 1);
    return (name === "sp" || name === "pic") &&
      find(kid(each, local(each.name) === "sp" ? "nvSpPr" : "nvPicPr"), "ph")
      ? [each]
      : [];
  });
}

/** What a shape takes from its layout and master when it is a placeholder. */
function inherited(node: XmlNode, layout: XmlNode | null, master: XmlNode | null): Inherited {
  const ph = find(kid(node, "nvSpPr") ?? kid(node, "nvPicPr"), "ph");
  if (!ph) return { boxes: [], styles: [], bodyPr: [], kind: "other", ph: false };
  const inLayout = matching(layout, ph);
  const inMaster = matching(master, find(inLayout, "ph") ?? ph);
  const sources = [inLayout, inMaster].filter(Boolean) as XmlNode[];
  return {
    boxes: sources.map((each) => boxOf(find(kid(each, "spPr"), "xfrm"))),
    styles: sources.flatMap((each) => kids(kid(each, "txBody"), "lstStyle")),
    bodyPr: sources.map((each) => kid(kid(each, "txBody"), "bodyPr")).filter(Boolean) as XmlNode[],
    kind: phKind(ph.attrs.type),
    ph: true,
  };
}

async function partOf(zip: Zip, name: string): Promise<XmlNode | null> {
  const bytes = await zip.read(name);
  if (!bytes) return null;
  const text = xmlText(bytes);
  if (text === null) throw new PptxUnreadable("not text");
  return parseXml(text);
}

async function relsOf(zip: Zip, part: string): Promise<Map<string, Rel>> {
  const name = `${part.slice(0, part.lastIndexOf("/") + 1)}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels`;
  const root = await partOf(zip, name);
  const rels = new Map<string, Rel>();
  for (const rel of root ? elements(root, "pr:Relationship") : [])
    rels.set(rel.attrs.Id ?? "", {
      type: rel.attrs.Type ?? "",
      target: rel.attrs.Target ?? "",
      external: rel.attrs.TargetMode === "External",
    });
  return rels;
}

const relOf = (rels: Map<string, Rel>, kind: string) =>
  [...rels.values()].find((rel) => relKind(rel.type) === kind && !rel.external);

/** What `read` gives, or `absent` when the file refuses the part; any other failure still throws. */
const orAbsent = <T>(read: Promise<T>, absent: T): Promise<T> =>
  read.catch((error: unknown) => {
    if (
      error instanceof ZipRefused ||
      error instanceof XmlRefused ||
      error instanceof PptxUnreadable
    )
      return absent;
    throw error;
  });

/** The presentation in `bytes`, read; throws `PptxUnreadable` when it can't be read at all. */
export async function readPptx(bytes: Uint8Array): Promise<Deck> {
  try {
    return await read(bytes);
  } catch (error) {
    throw error instanceof PptxUnreadable ? error : new PptxUnreadable(String(error));
  }
}

async function read(bytes: Uint8Array): Promise<Deck> {
  const zip = openZip(bytes);
  const top = await relsOf(zip, "");
  const main = relOf(top, "officeDocument");
  const part = main ? resolveTarget("", main.target) : "ppt/presentation.xml";
  const presentation = await partOf(zip, part);
  if (!presentation || local(presentation.name) !== "presentation")
    throw new PptxUnreadable("no presentation");
  const rels = await relsOf(zip, part);
  const sldSz = kid(presentation, "sldSz");
  const size = {
    cx: intIn(sldSz?.attrs.cx, SLIDE_MIN, SLIDE_MAX) ?? DEFAULT_SIZE.cx,
    cy: intIn(sldSz?.attrs.cy, SLIDE_MIN, SLIDE_MAX) ?? DEFAULT_SIZE.cy,
  };

  // Each master links its own theme; one that links none takes the presentation's. A slide whose
  // layout names no master is drawn through the first one.
  const presentationTheme = relOf(rels, "theme");
  const reader = new Reader(
    zip,
    size,
    presentationTheme ? resolveTarget(part, presentationTheme.target) : null,
  );
  const masterRel = relOf(rels, "slideMaster");
  const firstMasterPart = masterRel ? resolveTarget(part, masterRel.target) : null;
  if (
    zip.has("ppt/vbaProject.bin") ||
    [...rels.values()].some((rel) => relKind(rel.type) === "vbaProject")
  )
    reader.left.add("macros");
  if (
    zip.names.some((name) => name.startsWith("ppt/fonts/")) ||
    kid(presentation, "embeddedFontLst")
  )
    reader.left.add("fonts");

  const ids = kids(kid(presentation, "sldIdLst"), "sldId");
  const slides: Slide[] = [];
  for (const id of ids.slice(0, MAX_PPTX_SLIDES)) {
    // The slide itself is something handed over, charged before what it holds; past the deck's
    // budget no more slides are handed over, empty or not.
    if (!reader.count(1)) break;
    const rel = rels.get(id.attrs["r:id"] ?? "");
    if (!rel || rel.external || relKind(rel.type) !== "slide") continue;
    const slidePart = resolveTarget(part, rel.target);
    const slide = await reader.part(slidePart);
    if (!slide) continue;
    const slideRels = await reader.rels(slidePart);
    const layoutRel = relOf(slideRels, "slideLayout");
    const layoutPart = layoutRel ? resolveTarget(slidePart, layoutRel.target) : null;
    const layout = layoutPart ? await reader.part(layoutPart) : null;
    const layoutRels = layoutPart ? await reader.rels(layoutPart) : new Map<string, Rel>();
    const masterOfLayout = relOf(layoutRels, "slideMaster");
    const masterPart =
      masterOfLayout && layoutPart
        ? resolveTarget(layoutPart, masterOfLayout.target)
        : firstMasterPart;
    const master = masterPart ? await reader.part(masterPart) : null;
    const look = await reader.look(masterPart);
    if (kid(slide, "timing") && find(kid(slide, "timing"), "par")) reader.left.add("animations");
    if (kid(slide, "transition")) reader.left.add("animations");
    // The background: the slide's own, else its layout's, else its master's, else white.
    const background =
      [slide, layout, master]
        .map((each) => {
          const bg = kid(kid(each ?? undefined, "cSld"), "bg");
          return fillOf(kid(bg, "bgPr"), look.theme) ?? colorOf(kid(bg, "bgRef"), look.theme);
        })
        .find(Boolean) ?? WHITE;
    const shapes: Shape[] = [];
    await reader.shapes(
      find(slide, "spTree"),
      (box) => box,
      0,
      { rels: slideRels, part: slidePart, layout, master, look, background },
      shapes,
    );
    // The notes: the notes page's body text, as paragraphs.
    const notesRel = relOf(slideRels, "notesSlide");
    const notesPart = notesRel ? resolveTarget(slidePart, notesRel.target) : null;
    const notesRoot = notesPart ? await reader.part(notesPart) : null;
    const notes: string[] = [];
    for (const sp of notesRoot ? collect(find(notesRoot, "spTree")!) : []) {
      const ph = find(sp, "ph");
      if (ph?.attrs.type !== "body") continue;
      for (const p of kids(kid(sp, "txBody"), "p")) {
        const text = textOfParagraph(p);
        // Notes are text drawn too: counted against the deck's budget, each note one more.
        const kept = reader.charge(text);
        if (kept.trim() && reader.count(1)) notes.push(kept);
      }
    }
    slides.push({ shapes, background, notes });
  }

  // The pictures inside the file, each read once, only as a type a picture is drawn as.
  const pictures: Deck["pictures"] = [];
  const cache = new Map<string, DocxPicture | null>();
  for (const target of reader.pictureTargets) {
    let picture = cache.get(target);
    if (picture === undefined) {
      picture = null;
      try {
        const data = await zip.read(target, MAX_PICTURE_BYTES);
        const type = data && pictureTypeOf(data);
        if (data && type) picture = { type, bytes: data };
      } catch {
        // Past its bound, or not what it says: not drawn.
      }
      cache.set(target, picture);
    }
    pictures.push(picture);
  }

  return {
    aspect: size.cx / size.cy,
    slides,
    totalSlides: ids.length,
    pictures,
    left: LEFT_ORDER.filter((each) => reader.left.has(each)),
    cut: reader.cut,
  };
}

const LEFT_ORDER: PptxLeft[] = [
  "animations",
  "charts",
  "diagrams",
  "media",
  "objects",
  "fonts",
  "macros",
];
