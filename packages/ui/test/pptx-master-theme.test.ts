// F-652, #1556: a presentation with two slide masters draws each slide through its own layout's
// master: that master's theme, its map of colour names (bg1, tx1, bg2, tx2) onto the theme, and
// its text styles, for the slide's background and its shapes. The decks are the made-up briefing
// deck of pptx-fixtures.ts (its dark master, dk2 #16324f), with a second master, its own theme
// (dk2 #641b36), its own colour map and a title and content layout added here in plain code.
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readPptx, type Shape, type Slide } from "../src/work/pptx/pptx.ts";
import { zip, type ZipFile } from "./docx-fixtures.ts";
import { deckFiles, p, ph, r, xfrm } from "./pptx-fixtures.ts";

const deflate = (bytes: Uint8Array) => new Uint8Array(deflateRawSync(bytes));
const NS =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (list: Array<[string, string, string]>) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;
const tree = (shapes: string) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree>`;

const EMBER = `<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Ember"><a:themeElements><a:clrScheme name="Ember"><a:dk1><a:srgbClr val="2A1A22"/></a:dk1><a:lt1><a:srgbClr val="FFF8F0"/></a:lt1><a:dk2><a:srgbClr val="641B36"/></a:dk2><a:lt2><a:srgbClr val="F6E7EC"/></a:lt2><a:accent1><a:srgbClr val="F2C14E"/></a:accent1><a:accent2><a:srgbClr val="D9A441"/></a:accent2></a:clrScheme></a:themeElements></a:theme>`;

/**
 * The second master: dark through its colour map (bg1 onto dk1, tx1 onto lt1, bg2 onto dk2, tx2
 * onto lt2), its background bg2, its titles tx2 and its body text tx1.
 */
const SECOND_MASTER = `<?xml version="1.0" encoding="UTF-8"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill></p:bgPr></p:bg>${tree(
  ph("title", null, "", xfrm(838200, 365125, 10515600, 1325563)) +
    ph("body", 1, "", xfrm(838200, 1825625, 10515600, 4351338)),
)}</p:cSld><p:clrMap bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent1" accent4="accent2" accent5="accent1" accent6="accent2" hlink="accent1" folHlink="accent2"/><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2600"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;

/** A box filled with the theme's accent1, its text in bg1, as the slide's master maps it. */
const accentBox = (text: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="20" name="box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(7620000, 4572000, 3733800, 1143000)}<a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB" sz="2000"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

/**
 * A deck whose slides are drawn through the masters `order` names, in that order: 1 the first
 * master, 2 the second, each by its own title and content layout. The second master links its
 * own theme, the first master's (`shared`) or none (`none`, so the presentation's); its layout
 * links no master at all when `layoutMaster` is false.
 */
function twoMasters(
  order: Array<1 | 2>,
  {
    theme = "own",
    layoutMaster = true,
  }: { theme?: "own" | "shared" | "none"; layoutMaster?: boolean } = {},
) {
  const themeRel: Array<[string, string, string]> =
    theme === "none"
      ? []
      : [["rT", "theme", theme === "own" ? "../theme/theme2.xml" : "../theme/theme1.xml"]];
  const extra: ZipFile[] = [
    { name: "ppt/theme/theme2.xml", data: EMBER },
    { name: "ppt/slideMasters/slideMaster2.xml", data: SECOND_MASTER },
    {
      name: "ppt/slideMasters/_rels/slideMaster2.xml.rels",
      data: rels([["rL1", "slideLayout", "../slideLayouts/slideLayout4.xml"], ...themeRel]),
    },
    {
      name: "ppt/slideLayouts/slideLayout4.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content">${tree(ph("title", null, "") + ph(null, 1, ""))}</p:cSld></p:sldLayout>`,
    },
    ...(layoutMaster
      ? [
          {
            name: "ppt/slideLayouts/_rels/slideLayout4.xml.rels",
            data: rels([["rM", "slideMaster", "../slideMasters/slideMaster2.xml"]]),
          },
        ]
      : []),
  ];
  const files = deckFiles({
    dark: true,
    slides: order.map((master, n) => ({
      layout: 1 as const,
      shapes:
        ph("title", null, p(r(`Slide ${n + 1}, master ${master}`))) +
        ph(null, 1, p(r("Crews meet at the north gate"))) +
        accentBox("Bring water"),
    })),
    presentationRels: [["rM2", "slideMaster", "slideMasters/slideMaster2.xml"]],
    extra,
    deflate,
  }).map((file) => {
    if (typeof file.data !== "string") return file;
    if (file.name === "ppt/presentation.xml")
      return {
        ...file,
        data: file.data.replace(
          "</p:sldMasterIdLst>",
          '<p:sldMasterId id="2147483660" r:id="rM2"/></p:sldMasterIdLst>',
        ),
      };
    // The second master's slides are drawn by its layout.
    const n = /^ppt\/slides\/_rels\/slide(\d+)\.xml\.rels$/.exec(file.name)?.[1];
    return n && order[Number(n) - 1] === 2
      ? { ...file, data: file.data.replace("slideLayout2.xml", "slideLayout4.xml") }
      : file;
  });
  return readPptx(zip(files));
}

const textShape = (shape: Shape | undefined) => {
  if (shape?.kind !== "text") throw new Error("not a text shape");
  return shape;
};
/** A slide's colours as drawn: its background, its title's, its body's, its box's fill and text. */
const colours = (slide: Slide) => {
  const [title, body, box] = slide.shapes.map(textShape);
  return {
    background: slide.background,
    title: title!.paras[0]!.runs[0]!.color,
    body: body!.paras[0]!.runs[0]!.color,
    fill: box!.fill,
    box: box!.paras[0]!.runs[0]!.color,
  };
};

/** The first master's slides: the briefing's dark master, as one master draws them. */
const FIRST = {
  background: "#16324f",
  title: "#ffffff",
  body: "#ffffff",
  fill: "#2f6fb0",
  box: "#ffffff",
};
/** The second master's, in its own theme through its own map: dk2 is #641b36 there. */
const SECOND = {
  background: "#641b36",
  title: "#f6e7ec",
  body: "#fff8f0",
  fill: "#f2c14e",
  box: "#2a1a22",
};

describe("a presentation with more than one slide master", () => {
  it("F-652: each slide takes its background, text and fills from its own layout's master and that master's theme and colour map, in any order", async () => {
    const deck = await twoMasters([2, 1, 1, 2, 1, 2]);
    expect(deck.slides.map(colours)).toEqual([SECOND, FIRST, FIRST, SECOND, FIRST, SECOND]);
    // Each slide still takes its places, sizes and bullets through its master.
    const body = textShape(deck.slides[0]!.shapes[1]);
    expect(body.paras[0]!.bullet).toBe("•");
    expect(body.paras[0]!.runs[0]!.size).toBeCloseTo((26 * 12_700) / 12_192_000, 5);
    expect(textShape(deck.slides[0]!.shapes[0]).paras[0]!.runs[0]!.bold).toBe(true);
  });

  it("F-652: a second master on the first one's theme, or on the presentation's, maps it its own way", async () => {
    for (const theme of ["shared", "none"] as const) {
      const deck = await twoMasters([1, 2], { theme });
      expect(deck.slides.map(colours)).toEqual([
        FIRST,
        // The first theme's dk2 and lt2 through the second master's map; its bg1 (dk1, #1d2127)
        // doesn't read on accent1, so the box's text is the white that does.
        {
          background: "#16324f",
          title: "#eef1f4",
          body: "#ffffff",
          fill: "#2f6fb0",
          box: "#ffffff",
        },
      ]);
    }
  });

  it("F-652: a slide whose layout names no master is drawn through the first master, as before", async () => {
    const deck = await twoMasters([2, 1], { layoutMaster: false });
    expect(deck.slides.map(colours)).toEqual([FIRST, FIRST]);
  });
});
