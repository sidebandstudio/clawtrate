// F-652: a presentation a bot hands over is read into slides of plain kinds, each shape placed as
// a share of its slide (inherited from its layout and master where it gives none, and clamped to
// the slide), within bounds, and nothing in it is fetched or run. The decks are made up
// (pptx-fixtures.ts).
import {
  MAX_PPTX_CHARS,
  MAX_PPTX_GROUP_NESTING,
  MAX_PPTX_PICTURES,
  MAX_PPTX_SHAPES,
  MAX_PPTX_SLIDES,
  type ChatFile,
} from "@clawtrate/core";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { bodyOf, typeWords } from "../src/work/artifact.ts";
import { contentPhase } from "../src/work/ArtifactReader.tsx";
import { contrast, readPptx, readable, type Shape } from "../src/work/pptx/pptx.ts";
import { readPptxPhase } from "../src/work/pptx/PptxBody.tsx";
import { PPTX_WORDS } from "../src/work/pptx/words.ts";
import { zip } from "./docx-fixtures.ts";
import {
  box,
  deckFiles,
  inheritedPptx,
  launchPptx,
  longPptx,
  p,
  pic,
  picturesPptx,
  r,
  talkPptx,
  xfrm,
} from "./pptx-fixtures.ts";

const deflate = (bytes: Uint8Array) => new Uint8Array(deflateRawSync(bytes));
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);
const one = (shapes: string, extra: Parameters<typeof deckFiles>[0] = { slides: [] }) =>
  readPptx(
    zip(
      deckFiles({ ...extra, slides: [{ layout: 1, ...(extra.slides[0] ?? {}), shapes }], deflate }),
    ),
  );
const textOf = (shape: Shape | undefined) =>
  shape?.kind === "text"
    ? shape.paras.map((para) => para.runs.map((run) => run.text).join("")).join(" / ")
    : "";
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 2);

describe("a presentation read into slides", () => {
  it("F-652: a talk gives text placed by its layout, sized by its master, with bullets at their levels, and its notes", async () => {
    const deck = await readPptx(talkPptx(deflate));
    expect(deck.aspect).toBeCloseTo(16 / 9, 3);
    expect(deck.slides).toHaveLength(3);
    const [title, subtitle] = deck.slides[0]!.shapes;
    expect(textOf(title)).toBe("Ridge loop: spring repairs");
    // The title slide's layout places its title and centres it, at its own size.
    near(title!.x, 1_524_000 / 12_192_000);
    expect(title?.kind === "text" && title.anchor).toBe("bottom");
    expect(title?.kind === "text" && title.paras[0]!.align).toBe("center");
    expect(title?.kind === "text" && title.paras[0]!.runs[0]!.size).toBeCloseTo(
      (54 * 12_700) / 12_192_000,
      5,
    );
    expect(subtitle?.kind === "text" && subtitle.paras[0]!.bullet).toBeNull();
    const body = deck.slides[1]!.shapes[1];
    expect(body?.kind === "text" && body.paras.map((para) => [para.level, para.bullet])).toEqual([
      [0, "•"],
      [1, "–"],
      [0, "•"],
      [0, "•"],
    ]);
    expect(deck.slides[1]!.notes).toEqual([
      "Photos of the bridge are on the next slide.",
      "Ask the north crew about the rail.",
    ]);
    expect(deck.slides[0]!.background).toBe("#ffffff");
    expect(deck.left).toEqual([]);
  });

  it("F-652: a picture takes its placeholder's place; a table and a filled box are drawn, text reading against its own box", async () => {
    const deck = await readPptx(picturesPptx(PNG, deflate));
    const picture = deck.slides[0]!.shapes.find((shape) => shape.kind === "picture");
    expect(picture).toMatchObject({
      kind: "picture",
      picture: 0,
      alt: "The fern gully bridge, with its two cracked boards",
    });
    near(picture!.x, 6_172_200 / 12_192_000);
    expect(deck.pictures).toEqual([{ type: "image/png", bytes: PNG }]);
    const table = deck.slides[1]!.shapes.find((shape) => shape.kind === "table");
    expect(table?.kind === "table" && table.rows).toEqual([
      ["Item", "Count", "Cost"],
      ["Boards", "2", "64.00"],
      ["Rail screws", "12", "9.60"],
      ["Sign", "1", "38.00"],
    ]);
    const total = deck.slides[1]!.shapes.find((shape) => textOf(shape).startsWith("Total"));
    expect(total).toMatchObject({ kind: "text", fill: "#2f6fb0", anchor: "middle" });
    expect(total?.kind === "text" && total.paras[0]!.runs[0]!.color).toBe("#ffffff");
  });

  it("F-652: a deck that gives no places or sizes of its own takes them, its background and its colours from its layout and master", async () => {
    const deck = await readPptx(inheritedPptx(deflate));
    const [slide1, slide2, slide3] = deck.slides;
    expect(slide2!.background).toBe("#16324f");
    const [title, body] = slide2!.shapes;
    near(title!.x, 838_200 / 12_192_000);
    near(title!.y, 365_125 / 6_858_000);
    near(body!.h, 4_351_338 / 6_858_000);
    expect(title?.kind === "text" && title.paras[0]!.runs[0]).toMatchObject({
      color: "#ffffff",
      bold: true,
    });
    expect(body?.kind === "text" && body.paras[0]!.runs[0]!.size).toBeCloseTo(
      (26 * 12_700) / 12_192_000,
      5,
    );
    // Two content: the columns of its layout.
    const [, left, right] = slide3!.shapes;
    expect(left!.x).toBeLessThan(0.5);
    expect(right!.x).toBeGreaterThan(0.5);
    expect(textOf(slide1!.shapes[0])).toBe("Crew rota for June");
  });

  it("F-652: a group's children are placed through its own box", async () => {
    const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="50" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="6096000" y="0"/><a:ext cx="6096000" cy="3429000"/><a:chOff x="0" y="0"/><a:chExt cx="12192000" cy="6858000"/></a:xfrm></p:grpSpPr>${box(xfrm(0, 0, 12192000, 6858000), p(r("inside")))}</p:grpSp>`;
    const deck = await one(group);
    const shape = deck.slides[0]!.shapes[0]!;
    expect(shape).toMatchObject({ kind: "text", x: 0.5, y: 0, w: 0.5, h: 0.5 });
  });

  it("F-652: every place and size is clamped to the slide, and one that isn't a whole number isn't drawn", async () => {
    const deck = await one(
      box(xfrm(-5_000_000, -1, 900_000_000, 900_000_000), p(r("everywhere"))) +
        box('<a:xfrm><a:off x="1e400" y="0"/><a:ext cx="10" cy="10"/></a:xfrm>', p(r("nowhere"))),
    );
    expect(deck.slides[0]!.shapes).toEqual([
      expect.objectContaining({ kind: "text", x: 0, y: 0, w: 1, h: 1 }),
    ]);
  });

  it("F-652: a presentation opens as one; a file named as one that isn't a zip has no preview", () => {
    expect(bodyOf("crew-talk.pptx", null, talkPptx())).toBe("pptx");
    expect(bodyOf("with-macros.pptm", null, talkPptx())).toBe("pptx");
    expect(bodyOf("old-slides.pptx", null, new TextEncoder().encode("not a zip"))).toBe("none");
    expect(typeWords("crew-talk.pptx", null)).toBe("Presentation");
  });

  it("F-652: text the file colours keeps its colour only where it reads", () => {
    expect(readable("#2f6fb0", "#ffffff")).toBe("#2f6fb0");
    expect(readable("#eeeeee", "#ffffff")).toBe("#1a1a1a");
    expect(readable(null, "#16324f")).toBe("#ffffff");
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
  });
});

describe("a presentation, bounded", () => {
  it("F-652: past its slides a deck shows the first ones and says so", async () => {
    const deck = await readPptx(longPptx(MAX_PPTX_SLIDES + 10, deflate));
    expect(deck.slides).toHaveLength(MAX_PPTX_SLIDES);
    expect(deck.totalSlides).toBe(MAX_PPTX_SLIDES + 10);
    expect(PPTX_WORDS.slidesCut(200, 210)).toBe(
      "This preview shows the first 200 of 210 slides; Download gives the whole file.",
    );
  }, 60_000);

  it("F-652: past its shapes, its characters, its pictures or its groups' nesting, a deck is cut", async () => {
    const many = await one(
      Array.from({ length: MAX_PPTX_SHAPES + 5 }, () => box(xfrm(0, 0, 10, 10), p(r("a")))).join(
        "",
      ),
    );
    expect(many.slides[0]!.shapes).toHaveLength(MAX_PPTX_SHAPES);
    expect(many.cut).toBe(true);
    const long = await one(box(xfrm(0, 0, 10, 10), p(r("x".repeat(MAX_PPTX_CHARS + 10)))));
    // The paragraph counts as one character, its text the rest.
    expect(textOf(long.slides[0]!.shapes[0])).toHaveLength(MAX_PPTX_CHARS - 1);
    expect(long.cut).toBe(true);
    const pictures = await one(
      Array.from({ length: MAX_PPTX_PICTURES + 1 }, () => pic("rP", "p", xfrm(0, 0, 10, 10))).join(
        "",
      ),
      { slides: [{ layout: 1, shapes: "", media: { rP: "p.png" } }], media: { "p.png": PNG } },
    );
    expect(pictures.slides[0]!.shapes).toHaveLength(MAX_PPTX_PICTURES);
    expect(pictures.cut).toBe(true);
    let nested = box(xfrm(0, 0, 10, 10), p(r("deep")));
    for (let n = 0; n <= MAX_PPTX_GROUP_NESTING; n += 1)
      nested = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${60 + n}" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${nested}</p:grpSp>`;
    const deep = await one(nested);
    expect(deep.slides[0]!.shapes).toEqual([]);
    expect(deep.cut).toBe(true);
  }, 60_000);

  it("F-652: empty paragraphs and table cells count too: a slide of nothing can't post without end", async () => {
    const empty = `<p:sp><p:nvSpPr><p:cNvPr id="70" name="e"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 10, 10)}</p:spPr><p:txBody><a:bodyPr/>${"<a:p/>".repeat(200_000)}${p(r("seen"))}</p:txBody></p:sp>`;
    const deck = await one(empty, { slides: [{ layout: 1, shapes: "" }] });
    const shape = deck.slides[0]!.shapes[0];
    expect(shape?.kind === "text" && shape.paras.length).toBeLessThanOrEqual(200_001);
    // Five such slides would pass the deck's characters: the later ones are cut.
    const five = await readPptx(
      zip(
        deckFiles({
          slides: Array.from({ length: 6 }, () => ({ layout: 1 as const, shapes: empty })),
          deflate,
        }),
      ),
    );
    const paras = five.slides
      .flatMap((slide) => slide.shapes)
      .reduce((n, each) => n + (each.kind === "text" ? each.paras.length : 0), 0);
    expect(paras).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(five.cut).toBe(true);
  }, 120_000);

  it("F-652: a slide's notes count against the deck's characters too", async () => {
    const deck = await one(box(xfrm(0, 0, 10, 10), p(r("x".repeat(MAX_PPTX_CHARS - 5)))), {
      slides: [{ layout: 1, shapes: "", notes: ["y".repeat(100)] }],
    });
    expect(deck.slides[0]!.notes.join("").length).toBeLessThanOrEqual(5);
    expect(deck.cut).toBe(true);
  }, 60_000);
});

describe("a crafted presentation", () => {
  it("F-652: a chart, a video, an embedded object, animations, carried fonts and macros are named and never loaded or run", async () => {
    const launch = await readPptx(launchPptx(PNG, deflate));
    expect(launch.left).toEqual(["animations", "charts", "media"]);
    expect(PPTX_WORDS.left(launch.left)).toBe(
      "This preview leaves out its animations and transitions, charts and video and sound.",
    );
    const object = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="42" name="o"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj r:id="rO"/></a:graphicData></a:graphic></p:graphicFrame>`;
    const outside = pic("rX", "outside", xfrm(0, 0, 10, 10));
    const deck = await one(
      object + outside + box(xfrm(0, 0, 10, 10), p(r('<script>alert("x")</script>'))),
      {
        slides: [{ layout: 1, shapes: "", media: {} }],
        presentationRels: [
          [
            "rV",
            "http://schemas.microsoft.com/office/2006/relationships/vbaProject",
            "vbaProject.bin",
          ],
        ],
        extra: [
          { name: "ppt/vbaProject.bin", data: new Uint8Array([0xd0, 0xcf]) },
          { name: "ppt/fonts/font1.fntdata", data: new Uint8Array([1]) },
          {
            name: "ppt/slides/_rels/slide1.xml.rels.extra",
            data: "",
          },
        ],
      },
    );
    expect(deck.left).toEqual(["objects", "fonts", "macros"]);
    // The outside picture has no relationship inside the file: it isn't drawn, and nothing is read.
    expect(deck.slides[0]!.shapes.filter((shape) => shape.kind === "picture")).toEqual([]);
    expect(textOf(deck.slides[0]!.shapes.find((shape) => shape.kind === "text"))).toBe(
      '<script>alert("x")</script>',
    );
    expect(PPTX_WORDS.left(deck.left)).toBe(
      "This preview leaves out its embedded objects and the fonts it carries. Its macros never run here.",
    );
  });

  it("F-652: a picture whose relationship points outside the file is never loaded", async () => {
    const files = deckFiles({
      slides: [{ layout: 1, shapes: pic("rOut", "outside", xfrm(0, 0, 10, 10)) }],
      deflate,
    }).map((file) =>
      file.name === "ppt/slides/_rels/slide1.xml.rels"
        ? {
            ...file,
            data: String(file.data).replace(
              "</Relationships>",
              '<Relationship Id="rOut" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://elsewhere.example/p.png" TargetMode="External"/></Relationships>',
            ),
          }
        : file,
    );
    const deck = await readPptx(zip(files));
    expect(deck.slides[0]!.shapes).toEqual([]);
    expect(deck.pictures).toEqual([]);
  });
});

describe("a presentation in the reader", () => {
  const file = (name: string): ChatFile =>
    ({ name, mimeType: null, sizeBytes: null, artifactId: "a" }) as unknown as ChatFile;

  it("F-652: a read answered after the reader moved on is dropped; one that can't be read says so", async () => {
    const phase = contentPhase(file("crew-talk.pptx"), null, talkPptx());
    if (phase.status !== "content") throw new Error("content");
    let current = true;
    const slow = (data: Uint8Array) =>
      readPptx(data).then((read) => {
        current = false;
        return read;
      });
    expect(await readPptxPhase(phase, slow, () => current)).toBeNull();
    expect((await readPptxPhase(phase, readPptx, () => true))?.pptx?.slides).toHaveLength(3);
    const broken = await readPptxPhase(
      { ...phase, data: new Uint8Array([0x50, 0x4b, 3, 4, 9]) },
      readPptx,
      () => true,
    );
    expect(broken).toMatchObject({ body: "none", why: PPTX_WORDS.unreadable });
    const doctype = zip(
      deckFiles({ slides: [{ layout: 1, shapes: "" }], deflate }).map((each) =>
        each.name === "ppt/slides/slide1.xml"
          ? {
              ...each,
              data: `<?xml version="1.0"?><!DOCTYPE p [<!ENTITY a "aa">]>${String(each.data).replace(/^<\?xml[^>]*\?>/, "")}`,
            }
          : each,
      ),
    );
    await expect(readPptx(doctype)).rejects.toThrow();
  });
});
