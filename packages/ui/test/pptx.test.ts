// F-652: a presentation a bot hands over is read into slides of plain kinds, each shape placed as
// a share of its slide (inherited from its layout and master where it gives none, and clamped to
// the slide), within bounds, and nothing in it is fetched or run. The decks are made up
// (pptx-fixtures.ts).
import {
  MAX_PICTURE_BYTES,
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
import {
  contrast,
  readPptx,
  readable,
  type Deck,
  type Shape,
  type Slide,
} from "../src/work/pptx/pptx.ts";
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
  ph,
  pic,
  picturesPptx,
  r,
  talkPptx,
  tbl,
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

/**
 * What a deck hands the page, counted as the reader charges it: one for each object (a slide, a
 * shape, a paragraph, a line break, a table row or cell, a note) and one for each character
 * (runs, bullets, cells, notes, a picture's text). It must stay within `MAX_PPTX_CHARS`.
 */
function posted(deck: Deck): number {
  let n = 0;
  for (const slide of deck.slides) {
    n += 1;
    for (const note of slide.notes) n += 1 + note.length;
    for (const shape of slide.shapes) {
      n += 1;
      if (shape.kind === "text")
        for (const para of shape.paras) {
          n += 1 + (para.bullet?.length ?? 0);
          for (const run of para.runs) n += run.text === "\n" ? 1 : run.text.length;
        }
      else if (shape.kind === "table")
        for (const row of shape.rows) {
          n += 1;
          for (const cell of row) n += 1 + cell.length;
        }
      else n += shape.alt.length;
    }
  }
  return n;
}
/** A text box at the slide's corner whose text body is `body`, as written. */
const raw = (body: string, lstStyle = "") =>
  `<p:sp><p:nvSpPr><p:cNvPr id="71" name="raw"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 10, 10)}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${lstStyle}</a:lstStyle>${body}</p:txBody></p:sp>`;
/** A table at the slide's corner whose rows are `rows`, as written. */
const rawTable = (rows: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="72" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
const slidesOf = (shapes: string[]) =>
  readPptx(
    zip(
      deckFiles({ slides: shapes.map((each) => ({ layout: 1 as const, shapes: each })), deflate }),
    ),
  );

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

  it("F-652: a deck that gives no places or sizes of its own takes them, its background and its colours from its layout and master, its theme reached through the master", async () => {
    // The briefing links its theme only from its slide master, not from the presentation.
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

  it("F-652: on a middle grey neither the app's black nor white reads on, the better of pure black and white does", () => {
    expect(contrast("#000000", "#777777")).toBeGreaterThan(contrast("#ffffff", "#777777"));
    expect(readable(null, "#777777")).toBe("#000000");
    expect(readable(null, "#ffffff")).toBe("#1a1a1a");
    expect(readable(null, "#1f3a5f")).toBe("#ffffff");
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
      "This preview shows the first 200 of 210 slides; Save gives the whole file.",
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
    // The slide, the shape and the paragraph count one each, its text the rest.
    expect(textOf(long.slides[0]!.shapes[0])).toHaveLength(MAX_PPTX_CHARS - 3);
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

describe("what a presentation's worker hands the page", () => {
  it("F-652: line breaks cost one each: a deck of nothing but line breaks is cut within the budget", async () => {
    const breaks = raw(`<a:p>${r("a")}${"<a:br/>".repeat(600_000)}</a:p>`);
    const deck = await slidesOf([breaks, breaks]);
    expect(posted(deck)).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(deck.cut).toBe(true);
  }, 180_000);

  it("F-652: a bullet's text is charged: numbered paragraphs past the budget are cut", async () => {
    const numbered = '<a:lvl1pPr><a:buAutoNum type="arabicPeriod"/></a:lvl1pPr>';
    const deck = await slidesOf([raw(p(r("a")).repeat(150_000), numbered)]);
    const shape = deck.slides[0]!.shapes[0];
    expect(shape?.kind === "text" && shape.paras[1]!.bullet).toBe("2.");
    expect(posted(deck)).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(deck.cut).toBe(true);
  }, 180_000);

  it("F-652: a table's rows cost one each, and its cells, empty or not", async () => {
    const rows = await slidesOf([
      rawTable("<a:tr/>".repeat(600_000)),
      rawTable("<a:tr/>".repeat(600_000)),
    ]);
    expect(posted(rows)).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(rows.cut).toBe(true);
    const cell = `<a:tr>${"<a:tc/>".repeat(600_000)}</a:tr>`;
    const cells = await slidesOf([rawTable(cell), rawTable(cell)]);
    expect(posted(cells)).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(cells.cut).toBe(true);
  }, 240_000);

  it("F-652: each shape, each slide, each note and a picture's text cost too", async () => {
    // Text up to near the budget, then shapes that would cost nothing: empty tables and pictures
    // with long text of their own.
    const nearly = box(xfrm(0, 0, 10, 10), p(r("x".repeat(MAX_PPTX_CHARS - 2_000))));
    const shapes =
      Array.from({ length: 100 }, () => pic("rP", "a".repeat(500), xfrm(0, 0, 10, 10))).join("") +
      rawTable("").repeat(300);
    const deck = await readPptx(
      zip(
        deckFiles({
          slides: [
            { layout: 1, shapes: nearly },
            { layout: 1, shapes, media: { rP: "p.png" } },
          ],
          media: { "p.png": PNG },
          deflate,
        }),
      ),
    );
    expect(posted(deck)).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(deck.cut).toBe(true);
  }, 60_000);

  it("F-652: each note costs one more than its text: many short notes past the budget are cut", async () => {
    const deck = await one(box(xfrm(0, 0, 10, 10), p(r("x".repeat(MAX_PPTX_CHARS - 3_000)))), {
      slides: [{ layout: 1, shapes: "", notes: Array.from({ length: 2_000 }, () => "y") }],
    });
    expect(posted(deck)).toBeLessThanOrEqual(MAX_PPTX_CHARS);
    expect(deck.cut).toBe(true);
  }, 60_000);

  it("F-652: a picture is drawn only from a picture's bytes, and only within its bound", async () => {
    const big = new Uint8Array(MAX_PICTURE_BYTES + 1);
    big.set(PNG);
    const deck = await readPptx(
      zip(
        deckFiles({
          slides: [
            {
              layout: 1,
              shapes:
                pic("rA", "fine", xfrm(0, 0, 10, 10)) +
                pic("rB", "not a picture", xfrm(0, 0, 10, 10)) +
                pic("rC", "too large", xfrm(0, 0, 10, 10)),
              media: { rA: "a.png", rB: "b.png", rC: "c.png" },
            },
          ],
          media: {
            "a.png": PNG,
            "b.png": new TextEncoder().encode("<svg onload=alert(1)>"),
            "c.png": big,
          },
          deflate,
        }),
      ),
    );
    expect(deck.pictures.map((each) => each?.type ?? null)).toEqual(["image/png", null, null]);
  }, 60_000);
});

const PLACE = xfrm(838200, 1825625, 10515600, 4351338);
const numbered = (type: string, start?: number) =>
  `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="${type}"${start ? ` startAt="${start}"` : ""}/>`;
const readSlides = async (...shapes: string[]) =>
  (
    await readPptx(
      zip(deckFiles({ slides: shapes.map((each) => ({ layout: 1 as const, shapes: each })) })),
    )
  ).slides;
const bulletsOf = (slide: Slide) =>
  slide.shapes.flatMap((shape) =>
    shape.kind === "text" ? shape.paras.map((para) => para.bullet) : [],
  );
const cellsOf = (slide: Slide) =>
  slide.shapes.flatMap((shape) => (shape.kind === "table" ? shape.rows : []));

describe("a numbered list on a slide", () => {
  it("#9417: a list that starts at 1 is numbered 1, 2", async () => {
    const list = ["Pack", "Load"].map((each) => p(r(each), 0, numbered("arabicPeriod"))).join("");
    const [slide] = await readSlides(ph(null, 1, list));
    expect(bulletsOf(slide!)).toEqual(["1.", "2."]);
  });

  it("#9417: a list that goes on from the slide before keeps its numbers", async () => {
    const list = ["Drive", "Unload"]
      .map((each) => p(r(each), 0, numbered("arabicPeriod", 3)))
      .join("");
    const [slide] = await readSlides(ph(null, 1, list));
    expect(bulletsOf(slide!)).toEqual(["3.", "4."]);
  });

  it("#9417: a list in Roman numerals shows them", async () => {
    const list = ["Scope", "Cost"].map((each) => p(r(each), 0, numbered("romanUcPeriod"))).join("");
    const [slide] = await readSlides(ph(null, 1, list));
    expect(bulletsOf(slide!)).toEqual(["I.", "II."]);
  });
});

describe("a line break in a slide's table or notes", () => {
  it("#9417: two paragraphs in one cell stay two lines", async () => {
    const table = tbl(PLACE, [["Team"]]).replace("</a:p>", `</a:p><a:p>${r("Lead")}</a:p>`);
    const [slide] = await readSlides(table);
    expect(cellsOf(slide!)).toEqual([["Team\nLead"]]);
  });

  it("#9417: a line break in a cell does not run its words together", async () => {
    const table = tbl(PLACE, [["Monday"]]).replace("</a:p>", `<a:br/>${r("Closed")}</a:p>`);
    const [slide] = await readSlides(table);
    expect(cellsOf(slide!)).toEqual([["Monday\nClosed"]]);
  });

  it("#9417: nor does one in the speaker's notes", async () => {
    const files = deckFiles({ slides: [{ layout: 1, shapes: "", notes: ["Pause"] }] });
    const notes = files.find((file) => file.name.includes("notesSlides/notesSlide1.xml"))!;
    notes.data = String(notes.data).replace(
      "</a:r></a:p>",
      `</a:r><a:br/>${r("Then go on")}</a:p>`,
    );
    expect((await readPptx(zip(files))).slides[0]!.notes).toEqual(["Pause\nThen go on"]);
  });
});
