// Made-up presentations for F-652, built here in plain code with the Word fixtures' zip writer: a
// theme, one master, three layouts (title, title and content, two content) and the slides. No
// binary of unknown origin is used. Everything written in them is invented.
import { zip, type ZipFile } from "./docx-fixtures.ts";

const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const NS = `${P} ${A} ${R}`;
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const W = 12_192_000;
const H = 6_858_000;

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const rels = (list: Array<[string, string, string, boolean?]>) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PACKAGE_RELS}">${list
    .map(
      ([id, type, target, external]) =>
        `<Relationship Id="${id}" Type="${type.startsWith("http") ? type : `${REL}/${type}`}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ""}/>`,
    )
    .join("")}</Relationships>`;

export const xfrm = (x: number, y: number, cx: number, cy: number) =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;

/** A run of text: its size in hundredths of a point and its colour, when given. */
export const r = (
  text: string,
  { sz, color, b }: { sz?: number; color?: string; b?: boolean } = {},
) =>
  `<a:r><a:rPr lang="en-GB"${sz ? ` sz="${sz}"` : ""}${b ? ' b="1"' : ""}>${color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : ""}</a:rPr><a:t>${esc(text)}</a:t></a:r>`;
/** A paragraph of runs at `level`. */
export const p = (runs: string, level = 0, extra = "") =>
  `<a:p>${level || extra ? `<a:pPr${level ? ` lvl="${level}"` : ""}>${extra}</a:pPr>` : ""}${runs}</a:p>`;

/** A placeholder shape: its type and index, an optional place of its own, its paragraphs. */
export const ph = (type: string | null, idx: number | null, paras: string, place = "") =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${(idx ?? 0) + 2}" name="ph"/><p:cNvSpPr/><p:nvPr><p:ph${type ? ` type="${type}"` : ""}${idx !== null ? ` idx="${idx}"` : ""}/></p:nvPr></p:nvSpPr><p:spPr>${place}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
/** A text box of its own at `place`, with a fill when given. */
export const box = (place: string, paras: string, fill?: string, anchor?: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="20" name="box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${place}${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : ""}</p:spPr><p:txBody><a:bodyPr${anchor ? ` anchor="${anchor}"` : ""}/><a:lstStyle/>${paras}</p:txBody></p:sp>`;
/** A picture by its relationship, at `place` or its placeholder's (`phIdx`). */
export const pic = (relId: string, alt: string, place: string, phIdx?: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="30" name="pic" descr="${esc(alt)}"/><p:cNvPicPr/><p:nvPr>${phIdx !== undefined ? `<p:ph type="pic" idx="${phIdx}"/>` : ""}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${relId}"/></p:blipFill><p:spPr>${place}</p:spPr></p:pic>`;
/** A table of rows of cell texts at `place`. */
export const tbl = (place: string, rows: string[][]) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="40" name="table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${/x="(\d+)"/.exec(place)![1]}" y="${/y="(\d+)"/.exec(place)![1]}"/><a:ext cx="${/cx="(\d+)"/.exec(place)![1]}" cy="${/cy="(\d+)"/.exec(place)![1]}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${rows
    .map(
      (row) =>
        `<a:tr h="370840">${row.map((cell) => `<a:tc><a:txBody><a:bodyPr/><a:p>${r(cell, { sz: 1400 })}</a:p></a:txBody></a:tc>`).join("")}</a:tr>`,
    )
    .join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;

const THEME = (dark: boolean) =>
  `<?xml version="1.0" encoding="UTF-8"?><a:theme ${A} name="Trail"><a:themeElements><a:clrScheme name="Trail"><a:dk1><a:srgbClr val="1D2127"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="${dark ? "16324F" : "2B3A4A"}"/></a:dk2><a:lt2><a:srgbClr val="EEF1F4"/></a:lt2><a:accent1><a:srgbClr val="2F6FB0"/></a:accent1><a:accent2><a:srgbClr val="E07B39"/></a:accent2></a:clrScheme></a:themeElements></a:theme>`;

/**
 * The master: a title and a body placeholder, sizes and bullets for each level, its background
 * (`dark`: the theme's dark blue, with light text) and its map of colour names.
 */
const MASTER = (dark: boolean) =>
  `<?xml version="1.0" encoding="UTF-8"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="${dark ? "dk2" : "bg1"}"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${ph("title", null, "", xfrm(838200, 365125, 10515600, 1325563))}${ph("body", 1, "", xfrm(838200, 1825625, 10515600, 4351338))}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="${dark ? "lt1" : "dk1"}" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent1" accent4="accent2" accent5="accent1" accent6="accent2" hlink="accent1" folHlink="accent2"/><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="${dark ? "lt1" : "tx2"}"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2600"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr><a:lvl2pPr><a:buChar char="–"/><a:defRPr sz="2200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl2pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;

const tree = (shapes: string) =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree>`;

const LAYOUTS = [
  // A title slide: a centred title and a subtitle under it.
  `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout ${NS} type="title"><p:cSld name="Title Slide">${tree(
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(1524000, 1922463, 9144000, 1655762)}</p:spPr><p:txBody><a:bodyPr anchor="b"/><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="5400"/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>` +
      `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Subtitle"/><p:cNvSpPr/><p:nvPr><p:ph type="subTitle" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(1524000, 3698875, 9144000, 1155700)}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle><a:lvl1pPr algn="ctr"><a:buNone/><a:defRPr sz="2400"/></a:lvl1pPr></a:lstStyle><a:p/></p:txBody></p:sp>`,
  )}</p:cSld></p:sldLayout>`,
  // Title and content: the master's places.
  `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content">${tree(ph("title", null, "") + ph(null, 1, ""))}</p:cSld></p:sldLayout>`,
  // Two content: a title, and two columns.
  `<?xml version="1.0" encoding="UTF-8"?><p:sldLayout ${NS} type="twoObj"><p:cSld name="Two Content">${tree(
    ph("title", null, "") +
      ph(null, 1, "", xfrm(838200, 1825625, 5181600, 4351338)) +
      ph(null, 2, "", xfrm(6172200, 1825625, 5181600, 4351338)),
  )}</p:cSld></p:sldLayout>`,
];

export type SlideSpec = {
  /** 0 title, 1 title and content, 2 two content. */
  layout: 0 | 1 | 2;
  shapes: string;
  notes?: string[];
  /** Pictures this slide shows, by relationship id: their file names under `ppt/media/`. */
  media?: Record<string, string>;
  extra?: string;
};

/** A deck of `slides`, with `media` inside it, as zip files; `dark` gives it a dark master. */
export function deckFiles({
  slides,
  media = {},
  dark = false,
  extra = [],
  presentationRels = [],
  themeFromMaster = false,
  deflate,
}: {
  slides: SlideSpec[];
  media?: Record<string, Uint8Array>;
  dark?: boolean;
  /** The theme linked only from the slide master, as a deck may: not from the presentation. */
  themeFromMaster?: boolean;
  extra?: ZipFile[];
  presentationRels?: Array<[string, string, string, boolean?]>;
  deflate?: ((bytes: Uint8Array) => Uint8Array) | undefined;
}): ZipFile[] {
  const files: ZipFile[] = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`,
    },
    { name: "_rels/.rels", data: rels([["rId1", "officeDocument", "ppt/presentation.xml"]]) },
    {
      name: "ppt/presentation.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rM"/></p:sldMasterIdLst><p:sldIdLst>${slides
        .map((_, n) => `<p:sldId id="${256 + n}" r:id="rS${n + 1}"/>`)
        .join(
          "",
        )}</p:sldIdLst><p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="${H}" cy="${W}"/></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: rels([
        ["rM", "slideMaster", "slideMasters/slideMaster1.xml"],
        ...(themeFromMaster
          ? []
          : [["rT", "theme", "theme/theme1.xml"] as [string, string, string]]),
        ...slides.map(
          (_, n) => [`rS${n + 1}`, "slide", `slides/slide${n + 1}.xml`] as [string, string, string],
        ),
        ...presentationRels,
      ]),
    },
    { name: "ppt/theme/theme1.xml", data: THEME(dark) },
    { name: "ppt/slideMasters/slideMaster1.xml", data: MASTER(dark) },
    {
      name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      data: rels([
        ["rL1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
        ["rL2", "slideLayout", "../slideLayouts/slideLayout2.xml"],
        ["rL3", "slideLayout", "../slideLayouts/slideLayout3.xml"],
        ["rT", "theme", "../theme/theme1.xml"],
      ]),
    },
    ...LAYOUTS.flatMap((xml, n) => [
      { name: `ppt/slideLayouts/slideLayout${n + 1}.xml`, data: xml },
      {
        name: `ppt/slideLayouts/_rels/slideLayout${n + 1}.xml.rels`,
        data: rels([["rM", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
      },
    ]),
    ...Object.entries(media).map(([name, data]) => ({ name: `ppt/media/${name}`, data })),
    ...extra,
  ];
  slides.forEach((slide, n) => {
    files.push({
      name: `ppt/slides/slide${n + 1}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS}><p:cSld>${tree(slide.shapes)}</p:cSld>${slide.extra ?? ""}</p:sld>`,
    });
    const slideRels: Array<[string, string, string, boolean?]> = [
      ["rL", "slideLayout", `../slideLayouts/slideLayout${slide.layout + 1}.xml`],
      ...Object.entries(slide.media ?? {}).map(
        ([id, name]) => [id, "image", `../media/${name}`] as [string, string, string],
      ),
    ];
    if (slide.notes) {
      slideRels.push(["rN", "notesSlide", `../notesSlides/notesSlide${n + 1}.xml`]);
      files.push({
        name: `ppt/notesSlides/notesSlide${n + 1}.xml`,
        data: `<?xml version="1.0" encoding="UTF-8"?><p:notes ${NS}><p:cSld>${tree(
          ph("sldImg", null, "") + ph("body", 1, slide.notes.map((note) => p(r(note))).join("")),
        )}</p:cSld></p:notes>`,
      });
    }
    files.push({ name: `ppt/slides/_rels/slide${n + 1}.xml.rels`, data: rels(slideRels) });
  });
  return files.map((file) => ({ ...file, deflate: file.deflate ?? deflate }));
}

const bullets = (lines: Array<string | [string, number]>) =>
  lines.map((line) => (typeof line === "string" ? p(r(line)) : p(r(line[0]), line[1]))).join("");

/** A talk: a title slide and two slides of bullets, with notes. */
export function talkPptx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  return zip(
    deckFiles({
      slides: [
        {
          layout: 0,
          shapes:
            ph("ctrTitle", null, p(r("Ridge loop: spring repairs"))) +
            ph("subTitle", 1, p(r("Volunteer crew briefing · June"))),
          notes: ["Welcome everyone; this takes ten minutes."],
        },
        {
          layout: 1,
          shapes:
            ph("title", null, p(r("What we found"))) +
            ph(
              null,
              1,
              bullets([
                "Fern gully bridge: two boards cracked",
                ["The left rail is loose", 1],
                "Ridge top: the trail sign is gone",
                "Old mill: the path is clear",
              ]),
            ),
          notes: [
            "Photos of the bridge are on the next slide.",
            "Ask the north crew about the rail.",
          ],
        },
        {
          layout: 1,
          shapes:
            ph("title", null, p(r("Work, in order"))) +
            ph(
              null,
              1,
              bullets([
                "Replace the cracked boards",
                ["Two boards of the same width", 1],
                "Put up a new sign at the ridge top",
                "Walk the loop again in July",
              ]),
            ),
        },
      ],
      deflate,
    }),
  );
}

/** A report with pictures: a two-column slide with a picture beside its bullets, and a table. */
export function picturesPptx(picture: Uint8Array, deflate?: (bytes: Uint8Array) => Uint8Array) {
  return zip(
    deckFiles({
      slides: [
        {
          layout: 2,
          shapes:
            ph("title", null, p(r("The bridge after the storm"))) +
            ph(
              null,
              1,
              bullets([
                "Two boards cracked across",
                "The left rail moves by hand",
                "Safe to walk with care",
              ]),
            ) +
            pic("rP", "The fern gully bridge, with its two cracked boards", "", 2),
          media: { rP: "bridge.png" },
          notes: ["The picture is from the walk on the 3rd."],
        },
        {
          layout: 1,
          shapes:
            ph("title", null, p(r("Costs"))) +
            tbl(xfrm(838200, 1825625, 6400800, 1483360), [
              ["Item", "Count", "Cost"],
              ["Boards", "2", "64.00"],
              ["Rail screws", "12", "9.60"],
              ["Sign", "1", "38.00"],
            ]) +
            box(
              xfrm(7620000, 1825625, 3733800, 1483360),
              p(r("Total 111.60", { sz: 2800, b: true, color: "FFFFFF" })),
              "2F6FB0",
              "ctr",
            ),
        },
      ],
      media: { "bridge.png": picture },
      deflate,
    }),
  );
}

/** A briefing that leans on its layout and master for everything: no slide gives a place or size. */
export function inheritedPptx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  return zip(
    deckFiles({
      dark: true,
      // Its theme reached through its master alone, as many decks link it.
      themeFromMaster: true,
      slides: [
        {
          layout: 0,
          shapes:
            ph("ctrTitle", null, p(r("Crew rota for June"))) +
            ph("subTitle", 1, p(r("North and south crews"))),
        },
        {
          layout: 1,
          shapes:
            ph("title", null, p(r("Saturdays"))) +
            ph(
              null,
              1,
              bullets([
                "7 June: north crew, the bridge",
                "14 June: south crew, the sign",
                "21 June: north crew, the old mill path",
              ]),
            ),
        },
        {
          layout: 2,
          shapes:
            ph("title", null, p(r("Bring"))) +
            ph(null, 1, bullets(["Gloves", "Water", "A rain shell"])) +
            ph(null, 2, bullets(["Saw and drill", "Screws", ["Ask for the long ones", 1]])),
        },
      ],
      deflate,
    }),
  );
}

/** A launch deck that has what the preview leaves out: a chart, a video, a transition and animations. */
export function launchPptx(poster: Uint8Array, deflate?: (bytes: Uint8Array) => Uint8Array) {
  const chart = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="41" name="chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="6172200" y="1825625"/><a:ext cx="5181600" cy="4351338"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rC"/></a:graphicData></a:graphic></p:graphicFrame>`;
  const video = `<p:pic><p:nvPicPr><p:cNvPr id="31" name="video" descr="The ridge walk"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rV"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rP"/></p:blipFill><p:spPr>${xfrm(838200, 1825625, 5181600, 2914650)}</p:spPr></p:pic>`;
  return zip(
    deckFiles({
      slides: [
        {
          layout: 1,
          shapes:
            ph("title", null, p(r("Volunteers this year"))) +
            chart +
            box(
              xfrm(838200, 1825625, 5181600, 1000000),
              p(r("Up by a third since spring.", { sz: 2400 })),
            ),
          extra:
            '<p:transition spd="med"><p:fade/></p:transition><p:timing><p:tnLst><p:par><p:cTn id="1"/></p:par></p:tnLst></p:timing>',
        },
        {
          layout: 1,
          shapes: ph("title", null, p(r("The walk, filmed"))) + video,
          media: { rP: "poster.png" },
        },
      ],
      media: { "poster.png": poster },
      extra: [{ name: "ppt/charts/chart1.xml", data: "<chartSpace/>" }],
      deflate,
    }),
  );
}

/** A deck of `count` short slides: past the slides the pane draws. */
export function longPptx(count: number, deflate?: (bytes: Uint8Array) => Uint8Array) {
  return zip(
    deckFiles({
      slides: Array.from({ length: count }, (_, n) => ({
        layout: 1 as const,
        shapes:
          ph("title", null, p(r(`Reading ${n + 1}`))) +
          ph(null, 1, p(r(`The gauge read ${(n % 9) + 1} cm.`))),
      })),
      deflate,
    }),
  );
}
