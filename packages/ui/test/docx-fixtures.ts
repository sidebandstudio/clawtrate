// Made-up Word documents for F-650, built here in plain code: a zip writer and the parts of a
// document. No binary of unknown origin is used. The unit tests deflate with Node's zlib; the
// fixture's scene (apps/desktop/src/fixture) stores its entries, since a page has no synchronous
// deflate. Everything written in them is invented.

const encoder = new TextEncoder();

export type ZipFile = {
  name: string;
  data: Uint8Array | string;
  /** Deflated with this, when given; stored otherwise. */
  deflate?: ((bytes: Uint8Array) => Uint8Array) | undefined;
  /** The size the directory says, when it should lie. */
  declaredSize?: number | undefined;
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip of `files`, in order, with a directory and an end record. */
export function zip(files: ZipFile[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = typeof file.data === "string" ? encoder.encode(file.data) : file.data;
    const packed = file.deflate ? file.deflate(raw) : raw;
    const name = encoder.encode(file.name);
    const size = file.declaredSize ?? raw.length;
    const crc = crc32(raw);
    const method = file.deflate ? 8 : 0;
    const local = new Uint8Array(30 + name.length + packed.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(8, method, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, packed.length, true);
    l.setUint32(22, size, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(packed, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(10, method, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, packed.length, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.set(name, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const directory = centrals.reduce((sum, each) => sum + each.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, directory, true);
  e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + directory + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const DRAWING = [
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
].join(" ");
const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A run of text, with its marks. */
export const run = (text: string, marks: string[] = []) =>
  `<w:r>${marks.length ? `<w:rPr>${marks.map((mark) => `<w:${mark}/>`).join("")}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
/** A paragraph of runs, in a style when given. */
export const para = (runs: string, style?: string, extra = "") =>
  `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>` : ""}${runs}</w:p>`;
/** A list item of `numId` at `level`. */
export const item = (text: string, numId: number, level = 0) =>
  para(
    run(text),
    undefined,
    `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`,
  );
/** A table of rows of cell texts; the first row repeats as its header. */
export const table = (rows: string[][]) =>
  `<w:tbl>${rows
    .map(
      (cells, index) =>
        `<w:tr>${index === 0 ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells
          .map((cell) => `<w:tc>${para(index === 0 ? run(cell, ["b"]) : run(cell))}</w:tc>`)
          .join("")}</w:tr>`,
    )
    .join("")}</w:tbl>`;
/** A picture inside the file, by its relationship id. */
export const picture = (relId: string, alt: string, widthPx: number, heightPx: number) =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="${widthPx * 9525}" cy="${heightPx * 9525}"/><wp:docPr id="1" name="Picture 1" descr="${escapeXml(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${relId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
<w:abstractNum w:abstractNumId="0">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val=""/></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/></w:lvl>
</w:abstractNum>
<w:abstractNum w:abstractNumId="1">
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl>
</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

/** The parts of a document whose body is `body`, as zip files; `deflate` packs each. */
export function docxFiles({
  body,
  media = {},
  rels = [],
  footnotes,
  extra = [],
  deflate,
  styles = STYLES,
  numbering = NUMBERING,
  section = "<w:sectPr/>",
}: {
  body: string;
  /** The styles part, when not the plain one. */
  styles?: string;
  /** The body's own section settings: its last section's page. */
  section?: string;
  /** The numbering part, when not the plain one. */
  numbering?: string;
  media?: Record<string, Uint8Array>;
  /** More relationships of the main part: `[id, type, target, external]`. */
  rels?: Array<[string, string, string, boolean?]>;
  footnotes?: string;
  extra?: ZipFile[];
  deflate?: ((bytes: Uint8Array) => Uint8Array) | undefined;
}): ZipFile[] {
  const relationships = [
    ["rStyles", `${REL_TYPE}/styles`, "styles.xml", false],
    ["rNumbering", `${REL_TYPE}/numbering`, "numbering.xml", false],
    ...(footnotes ? [["rNotes", `${REL_TYPE}/footnotes`, "footnotes.xml", false]] : []),
    ...Object.keys(media).map((name, index) => [
      `rPic${index + 1}`,
      `${REL_TYPE}/image`,
      `media/${name}`,
      false,
    ]),
    ...rels,
  ] as Array<[string, string, string, boolean?]>;
  const files: ZipFile[] = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${REL_TYPE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W} ${R} ${DRAWING}><w:body>${body}${section}</w:body></w:document>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PACKAGE_RELS}">${relationships
        .map(
          ([id, type, target, external]) =>
            `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ""}/>`,
        )
        .join("")}</Relationships>`,
    },
    { name: "word/styles.xml", data: styles },
    { name: "word/numbering.xml", data: numbering },
    ...(footnotes
      ? [
          {
            name: "word/footnotes.xml",
            data: `<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${W} ${R} ${DRAWING}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>${footnotes}</w:footnotes>`,
          },
        ]
      : []),
    ...Object.entries(media).map(([name, data]) => ({ name: `word/media/${name}`, data })),
    ...extra,
  ];
  return files.map((file) => ({ ...file, deflate: file.deflate ?? deflate }));
}

/** Only the PNG header through its dimensions. No pixel data is needed to check the limit. */
export function pngHeader(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

export function trailContactsDocx() {
  return zip(
    docxFiles({
      body:
        para(run("Trail contacts"), "Heading1") +
        para('<w:hyperlink r:id="crew">' + run("Trail crew") + "</w:hyperlink>") +
        para(picture("rPic1", "Trail map", 120, 120) + run("Map updates go to the crew.")),
      rels: [["crew", `${REL_TYPE}/hyperlink`, "mailto:crew@trails.example", true]],
      media: { "map.png": pngHeader(10_000, 10_001) },
    }),
  );
}

/** A report: a title, headings, marks, a link, lists, a table, a picture, a page break, a note. */
export function reportDocx(picturePng: Uint8Array, deflate?: (bytes: Uint8Array) => Uint8Array) {
  const body = [
    para(run("Trail maintenance report"), "Title"),
    para(
      run("Prepared for the volunteer crew after the spring walk of the ridge loop. ") +
        run("Two bridges", ["b"]) +
        run(" need work before summer, and ") +
        run("one sign", ["i"]) +
        run(" is ") +
        run("missing", ["u"]) +
        run(". The old start time of ") +
        run("06:30", ["strike"]) +
        run(" is now 07:30.") +
        '<w:r><w:footnoteReference w:id="1"/></w:r>',
    ),
    para(run("What we found"), "Heading1"),
    item("Fern gully bridge: two boards cracked.", 1),
    item("The left rail is loose.", 1, 1),
    item("Ridge top: the trail sign is gone.", 1),
    item("Old mill: the path is clear.", 1),
    para(run("Work, in order"), "Heading1"),
    item("Replace the cracked boards.", 2),
    item("Order two boards of the same width.", 2, 1),
    item("Fix the rail at the same visit.", 2, 1),
    item("Put up a new sign at the ridge top.", 2),
    para(run("Costs"), "Heading2"),
    table([
      ["Item", "Count", "Cost"],
      ["Boards", "2", "64.00"],
      ["Rail screws", "12", "9.60"],
      ["Sign", "1", "38.00"],
    ]),
    para(run("The bridge after the storm:")),
    para(picture("rPic1", "The fern gully bridge, with its two cracked boards", 320, 180)),
    para(
      run("The crew's notes are kept with the club; see ") +
        '<w:hyperlink r:id="rLink">' +
        run("the trail page") +
        "</w:hyperlink>" +
        run(" for the map."),
    ),
    '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
    para(run("Next walk"), "Heading1"),
    para(run("The next walk is on the first Saturday of June.")),
  ].join("");
  return zip(
    docxFiles({
      body,
      media: { "image1.png": picturePng },
      rels: [["rLink", `${REL_TYPE}/hyperlink`, "https://trails.example/ridge-loop", true]],
      footnotes: `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(" The time changed at the club meeting in March.")}</w:p></w:footnote>`,
      deflate,
    }),
  );
}

/**
 * A document that carries what must never run or load: a script, an event attribute, a frame, an
 * object, a picture kept outside the file, a link to a script address, a field's code, a comment,
 * a tracked change, a text box, a chart and macros.
 */
export function hostileDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const body = [
    para(run('<script>alert("x")</script>') + run('<img src=x onerror="alert(1)">')),
    para(run('<iframe src="https://elsewhere.example/"></iframe>')),
    // Markup of another namespace, and attributes no kind has.
    '<h:iframe xmlns:h="http://www.w3.org/1999/xhtml" src="https://elsewhere.example/"><h:p>Framed</h:p></h:iframe>',
    '<w:p onclick="alert(1)" w:onload="alert(2)"><w:r style="color:red"><w:t>Plain words</w:t></w:r></w:p>',
    '<w:p><w:r><w:object><v:shape xmlns:v="urn:schemas-microsoft-com:vml"/></w:object></w:r></w:p>',
    '<w:p><w:r><w:drawing><wp:inline><wp:docPr id="2" name="Outside" descr="outside"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:link="rOutside"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
    para('<w:hyperlink r:id="rScript">' + run("press here") + "</w:hyperlink>"),
    // A picture named as if inside, whose relationship points outside.
    para(picture("rOutsideEmbed", "outside too", 10, 10)),
    para(
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> INCLUDEPICTURE "https://elsewhere.example/p.png" </w:instrText></w:r><w:r><w:t>CODE AS TEXT</w:t></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        run("the field's stored result") +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
    ),
    para(
      '<w:commentRangeStart w:id="0"/>' + run("Commented text") + '<w:commentRangeEnd w:id="0"/>',
    ),
    para(
      '<w:ins w:id="1" w:author="A writer">' +
        run("Inserted words") +
        '</w:ins><w:del w:id="2" w:author="A writer"><w:r><w:delText>Deleted words</w:delText></w:r><w:r><w:t>Deleted as text</w:t></w:r></w:del>',
    ),
    '<w:p><w:r><w:drawing><wp:anchor><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>',
    '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
  ].join("");
  return zip(
    docxFiles({
      body,
      rels: [
        ["rOutside", `${REL_TYPE}/image`, "https://elsewhere.example/picture.png", true],
        ["rOutsideEmbed", `${REL_TYPE}/image`, "https://elsewhere.example/embed.png", true],
        ["rScript", `${REL_TYPE}/hyperlink`, "javascript:alert(1)", true],
        [
          "rVba",
          "http://schemas.microsoft.com/office/2006/relationships/vbaProject",
          "vbaProject.bin",
        ],
      ],
      extra: [{ name: "word/vbaProject.bin", data: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]) }],
      deflate,
    }),
  );
}

/** A document of `paragraphs` short paragraphs: past the blocks the pane draws. */
export function longDocx(paragraphs: number, deflate?: (bytes: Uint8Array) => Uint8Array) {
  const body = Array.from({ length: paragraphs }, (_, index) =>
    para(run(`Reading ${index + 1}: the water level was ${(index % 9) + 1} cm.`)),
  ).join("");
  return zip(docxFiles({ body, deflate }));
}

/** A document someone reviewed: a tracked change, a comment, a text box and a chart. */
export function reviewedDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const body = [
    para(run("Crew rota for June"), "Heading1"),
    para(
      run("Each crew works one Saturday. ") +
        '<w:ins w:id="1" w:author="Crew lead">' +
        run("Bring gloves and water.") +
        '</w:ins><w:del w:id="2" w:author="Crew lead"><w:r><w:delText>Tools are provided.</w:delText></w:r></w:del>',
    ),
    para(
      '<w:commentRangeStart w:id="0"/>' +
        run("Meet at the lake car park at 07:30.") +
        '<w:commentRangeEnd w:id="0"/>',
    ),
    table([
      ["Saturday", "Crew", "Work"],
      ["7 June", "North", "Fern gully bridge"],
      ["14 June", "South", "Ridge top sign"],
      ["21 June", "North", "Old mill path"],
    ]),
    '<w:p><w:r><w:drawing><wp:anchor><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent><w:p><w:r><w:t>Call if it rains.</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>',
    '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
    para(run("Hours by crew are in the chart above.")),
  ].join("");
  return zip(docxFiles({ body, deflate }));
}

/**
 * Notes with no heading over their first paragraph, then a heading longer than a quote names, with
 * a character in it that turns the direction of what follows, and a table under it; then a heading
 * of one unbroken word, over a table whose cell is one too.
 */
export function siteNotesDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const body = [
    para(run("Notes from the site visit, written before the crew met.")),
    para(
      run(
        "Bridge \u202eB2\u202c at the fern gully: its boards, rail and footings as found after the storm in May",
      ),
      "Heading1",
    ),
    table([
      ["Part", "State"],
      ["Boards", "Two cracked"],
      ["Rail", "Loose at the left post"],
    ]),
    para(run("The footings are sound.")),
    para(run("W".repeat(92)), "Heading2"),
    table([
      ["Key", "Value"],
      ["handle_quote_selection_bounds_for_the_gauge_readings_of_the_fern_gully_bridge", "12"],
    ]),
  ].join("");
  return zip(docxFiles({ body, deflate }));
}

/** A report whose review notes are stored in a separate part, in a different order. */
export function annotatedDocx(rest = " Keep the crossing signs in place.") {
  const marked = (id: number, text: string) =>
    `<w:commentRangeStart w:id="${id}"/>` +
    run(text) +
    `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
  const body = [
    para(run("North ridge trail"), "Heading1"),
    para(run("Field notes from the maintenance crew", ["i"])),
    para(
      run("The valley route crosses the stream twice. ") +
        marked(8, "Both footbridges are closed for repairs.") +
        run(rest),
    ),
    para(run("The ridge route"), "Heading2"),
    para(
      run("The path climbs through pine forest before the last switchback. ") +
        marked(3, "Allow an extra 20 minutes for the climb."),
    ),
    para(run("Reopen the lower trail once the crew has inspected both bridges.")),
  ].join("");
  const comments =
    `<w:comments ${W}>` +
    '<w:comment w:id="3" w:author="Trail crew">' +
    para(run("Add the elevation gain to the route card.")) +
    "</w:comment>" +
    '<w:comment w:id="8" w:author="Site lead">' +
    para(run("Keep the detour on the map until both inspections are complete.")) +
    para(run("Check the west bridge first.")) +
    "</w:comment></w:comments>";
  return zip(
    docxFiles({
      body,
      rels: [["review", REL_TYPE + "/comments", "notes/review.xml"]],
      extra: [{ name: "word/notes/review.xml", data: comments }],
    }),
  );
}

/**
 * A section's page: its size and margins in twentieths of a point, and how it starts; with
 * `frames`, the references to its headers and footers (`framesFor`) and whether its first page
 * has its own.
 */
export const sectPr = (
  width: number,
  height: number,
  margins: number | [number, number, number, number],
  type?: string,
  frames: { refs?: string; titlePage?: boolean } = {},
) => {
  const [top, right, bottom, left] =
    typeof margins === "number" ? [margins, margins, margins, margins] : margins;
  return `<w:sectPr>${frames.refs ?? ""}${type ? `<w:type w:val="${type}"/>` : ""}<w:pgSz w:w="${width}" w:h="${height}"${width > height ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}" w:header="708" w:footer="708" w:gutter="0"/>${frames.titlePage ? "<w:titlePg/>" : ""}</w:sectPr>`;
};

/** A field as Word writes one, in runs: its code, then the result it stored, in `marks`. */
export const field = (code: string, stored: string, marks: string[] = []) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escapeXml(code)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(stored, marks)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

/** A field as a simple one: its code an attribute, around the result it stored. */
export const simpleField = (code: string, stored: string) =>
  `<w:fldSimple w:instr=" ${escapeXml(code)} ">${run(stored)}</w:fldSimple>`;

/** A header or footer: which, the kind of page it is for, its paragraphs, and its pictures. */
export type FramePart = {
  kind: "header" | "footer";
  type: "default" | "first" | "even";
  body: string;
  media?: Record<string, Uint8Array>;
};

/**
 * The parts, relationships and section references of `parts`, for `docxFiles` and `sectPr`. Each
 * part's pictures are its own, by `rPic1` and on in its own relationships; `evenAndOdd` adds the
 * settings that give even pages their own.
 */
export function framesFor(parts: FramePart[], evenAndOdd = false) {
  const rels: Array<[string, string, string, boolean?]> = [];
  const extra: ZipFile[] = [];
  let refs = "";
  parts.forEach(({ kind, type, body, media = {} }, index) => {
    const name = `${kind}${index + 1}.xml`;
    const tag = kind === "header" ? "hdr" : "ftr";
    rels.push([`rFrame${index + 1}`, `${REL_TYPE}/${kind}`, name]);
    refs += `<w:${kind}Reference w:type="${type}" r:id="rFrame${index + 1}"/>`;
    extra.push({
      name: `word/${name}`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${tag} ${W} ${R} ${DRAWING}>${body}</w:${tag}>`,
    });
    const pictures = Object.entries(media);
    if (pictures.length)
      extra.push(
        {
          name: `word/_rels/${name}.rels`,
          data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PACKAGE_RELS}">${pictures
            .map(
              ([file], at) =>
                `<Relationship Id="rPic${at + 1}" Type="${REL_TYPE}/image" Target="media/${file}"/>`,
            )
            .join("")}</Relationships>`,
        },
        ...pictures.map(([file, data]) => ({ name: `word/media/${file}`, data })),
      );
  });
  if (evenAndOdd) {
    rels.push(["rSettings", `${REL_TYPE}/settings`, "settings.xml"]);
    extra.push({
      name: "word/settings.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings ${W}><w:evenAndOddHeaders/></w:settings>`,
    });
  }
  return { rels, extra, refs };
}

/** A styles part with the document's defaults and `styles` after them. */
export const stylesWith = (defaults: string, styles: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles ${W}><w:docDefaults>${defaults}</w:docDefaults>${styles}</w:styles>`;

/**
 * A student's essay, as a word processor sets one: Times New Roman at 12 points, double spaced,
 * each paragraph's first line indented half an inch; a centred title and the lines under it; then,
 * after a page break, its references, each hanging half an inch. US Letter, inch margins.
 */
/** An essay's styles: Times New Roman at 12 points, double spaced, first lines indented. */
const essayStyles = () =>
  stylesWith(
    '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="720"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Bibliography"><w:name w:val="Bibliography"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:style>',
  );

export function essayDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const styles = essayStyles();
  const centred = '<w:jc w:val="center"/><w:ind w:firstLine="0"/>';
  const body = [
    para(run("Shade and Spores: How Ferns Hold the Forest Floor"), "Title"),
    para(run("Mara Quill"), undefined, centred),
    para(run("Field Ecology 204: Forest Understory"), undefined, centred),
    para(run("Professor D. Okafor"), undefined, centred),
    para(run("October 14, 2026"), undefined, centred),
    para(
      run(
        "On the north slope of the ravine, where the canopy closes by late May, ferns are often the only green below knee height. They are easy to pass over as filler, yet the ground they cover behaves differently from the bare ground beside it: it holds water longer after rain, it loses less soil in a storm, and it shelters seedlings that would otherwise dry out within a week.",
      ),
    ),
    para(
      run(
        "This essay argues that ferns do quiet structural work in a shaded forest. Drawing on three seasons of plot counts and on published studies of understory cover, it shows how a fern layer slows runoff, how its litter feeds the soil, and why its loss after a dry summer is ",
      ) +
        run("felt", ["i"]) +
        run(" far more widely than the ferns themselves."),
    ),
    para(
      run(
        "The plots were laid out in pairs, one inside a stand of ferns and one on open ground a few metres away, so that slope, light and soil were as close to the same as the site allowed.",
      ),
    ),
    '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
    para(run("References", ["b"]), "Heading1"),
    para(
      run(
        "Brennan, L., & Sato, K. (2021). Understory cover and soil moisture after summer storms in temperate ravines. ",
      ) +
        run("Journal of Forest Floor Studies, 14", ["i"]) +
        run("(3), 211–229."),
      "Bibliography",
    ),
    para(
      run("Hollis, M. (2019). ") +
        run("Shade and spores: A field guide to woodland ferns", ["i"]) +
        run(" (2nd ed.). Northfield Press."),
      "Bibliography",
    ),
    para(
      run(
        "Okafor, D., Lind, P., & Varga, E. (2024). Litter fall and nutrient return under fern canopies over three growing seasons. ",
      ) +
        run("Ecology of the Understory, 9", ["i"]) +
        run(", 45–63."),
      "Bibliography",
    ),
  ].join("");
  return zip(docxFiles({ body, styles, section: sectPr(12240, 15840, 1440), deflate }));
}

const THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;

/**
 * A report set in its theme's sans fonts on A4 with three-quarter-inch margins: a title and
 * headings at their own sizes with space around them, a justified paragraph, a list, a table, a
 * caption at an exact line height, a code in a mono font; then a section on a landscape page.
 */
export function layoutReportDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const theme = (kind: string) => `<w:rFonts w:asciiTheme="${kind}" w:hAnsiTheme="${kind}"/>`;
  const styles = stylesWith(
    `<w:rPrDefault><w:rPr>${theme("minorHAnsi")}<w:sz w:val="22"/></w:rPr></w:rPrDefault>` +
      '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="80" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr>${theme("majorHAnsi")}<w:sz w:val="56"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="360" w:after="80"/></w:pPr><w:rPr>${theme("majorHAnsi")}<w:sz w:val="32"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr><w:rPr>${theme("majorHAnsi")}<w:sz w:val="26"/></w:rPr></w:style>` +
      '<w:style w:type="character" w:styleId="Code"><w:name w:val="Code"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>',
  );
  const body = [
    para(run("Alder Creek water survey"), "Title"),
    para(
      run(
        "This report sets out what the volunteer crew measured along Alder Creek over the first week of July: where the water was sampled, what each sample showed, and what the crew will do before the autumn survey. Every reading was taken by hand at the same hour of the morning, and every bottle was labelled at the bank.",
      ),
      undefined,
      '<w:jc w:val="both"/>',
    ),
    para(run("Sites"), "Heading1"),
    item("The footbridge below the mill, where the creek is widest.", 1),
    item("The bend by the old orchard, in deep shade.", 1),
    item("The culvert under the ridge road, after the storm drain joins.", 1),
    para(run("Readings"), "Heading1"),
    table([
      ["Site", "Temperature", "Clarity", "Nitrate"],
      ["Footbridge", "14.2 °C", "Clear", "0.8 mg/L"],
      ["Orchard bend", "12.9 °C", "Clear", "0.6 mg/L"],
      ["Culvert", "16.4 °C", "Cloudy", "2.1 mg/L"],
    ]),
    para(
      '<w:r><w:rPr><w:i/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">Readings taken at 09:00 on each of five mornings; the table gives the mean.</w:t></w:r>',
      undefined,
      '<w:spacing w:line="240" w:lineRule="exact"/>',
    ),
    para(
      run("Samples are filed under ") +
        '<w:r><w:rPr><w:rStyle w:val="Code"/></w:rPr><w:t>AC-2026-07</w:t></w:r>' +
        run(" in the club's freezer."),
      undefined,
      sectPr(11906, 16838, 1080),
    ),
    para(run("Next steps"), "Heading1"),
    item("Sample the culvert again after the next heavy rain.", 2),
    item("Ask the road crew where the storm drain begins.", 2),
    item("Repeat the full survey in the first week of October.", 2),
    para(run("Day sheets"), "Heading2"),
    para(
      run(
        "The crew keeps a paper copy of each day's sheet with the samples. Lines in this paragraph are at least eighteen points apart.",
      ),
      undefined,
      '<w:spacing w:line="360" w:lineRule="atLeast"/>',
    ),
  ].join("");
  return zip(
    docxFiles({
      body,
      styles,
      section: sectPr(16838, 11906, 1080),
      rels: [["rTheme", `${REL_TYPE}/theme`, "theme/theme1.xml"]],
      extra: [{ name: "word/theme/theme1.xml", data: THEME }],
      deflate,
    }),
  );
}

/**
 * A four-page essay with no break of its own: double spaced, first lines indented, its paragraphs
 * running from page to page. With `marks`, it carries where Word last broke each page, as a file
 * Word saved does: inside the third paragraph, at the sixth's start, and inside the eighth.
 * Without, as a file a program wrote: one run of text with nowhere to break.
 */
export function longEssayDocx(
  marks: boolean,
  deflate?: (bytes: Uint8Array) => Uint8Array,
  footer?: "course" | "count",
) {
  const mark = marks ? "<w:lastRenderedPageBreak/>" : "";
  /** A run that starts on a new page, where Word last broke one. */
  const after = (text: string) => `<w:r>${mark}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const centred = '<w:jc w:val="center"/><w:ind w:firstLine="0"/>';
  const body = [
    para(run("What the Ravine Keeps: Water, Soil and Ferns over Three Seasons"), "Title"),
    para(run("Mara Quill"), undefined, centred),
    para(run("Field Ecology 204: Forest Understory"), undefined, centred),
    para(run("November 20, 2026"), undefined, centred),
    para(
      run(
        "The ravine behind the field station is a narrow fold in the hill, steep on its north side and gentle on its south, with a stream that runs in spring and dries to a string of pools by August. For three seasons our class has counted what grows on its floor, weighed what falls onto it and measured how quickly it gives water back to the air. This essay sets out what those counts show about one group of plants that most visitors walk past without a glance: the ferns that cover the shaded slope from the stream bank to the first outcrop of rock.",
      ),
    ),
    para(
      run(
        "Ferns are old plants. They spread by spores rather than seeds, they grow from creeping stems that run just under the leaf litter, and they keep a closed canopy of fronds from late May until the first hard frost. Each of those habits matters to the ground beneath them. A creeping stem binds the top few centimetres of soil; a closed canopy breaks the force of rain before it lands; and a frond that dies back in autumn adds its weight to the litter at the very moment the trees above are dropping theirs.",
      ),
    ),
    para(
      run(
        "We laid out twelve pairs of plots, each pair a fern plot and an open plot no more than four metres apart, so that slope, light and soil were as close to the same as the site allowed. In each plot we set a rain gauge, a soil moisture probe at ten centimetres and a litter tray. We read the gauges and probes after every storm and emptied the trays on the first day of each month. Where a storm came at night, the first reading was taken at seven the next morning, ",
      ) +
        after(
          "before the sun reached the slope, so that no plot was read after it had begun to dry. Over the three seasons this gave us one hundred and four storm readings for every plot and thirty monthly weights of litter, enough to compare the pairs plot by plot rather than only on average.",
        ),
    ),
    para(
      run(
        "The first result is the simplest. After a storm of more than ten millimetres, the soil under ferns stayed above field capacity for a day and a half longer than the soil in the open plots beside them. The difference was largest in July, when the open plots dried within a single afternoon, and smallest in April, before the fronds had opened. It held on every one of the twelve pairs, though by very different margins, from a few hours on the lower slope to almost three days near the outcrop.",
      ),
    ),
    para(
      run(
        "Part of that difference is shade. A fern canopy cuts the light reaching the litter by about two thirds, and with less light the litter stays cooler and loses less water to the air. But shade alone does not explain the pattern, because three of our open plots sit under a gap in the trees that is just as shaded at midday as the fern plots beside them, and those three dried almost as quickly as the sunlit ones. Something else under the ferns was holding the water.",
      ),
    ),
    para(
      after(
        "That something, the litter trays suggest, is the ferns' own dead fronds. Fern plots collected nearly twice the weight of litter that open plots did between September and November, and the extra weight was almost all fern. Unlike the broad leaves of the maples overhead, which lie flat and shed water, dead fronds settle into a loose, springy mat that holds rain in its folds and lets it seep down slowly. Where we lifted the mat in October, the soil beneath it was dark and wet to the touch even after a dry week.",
      ),
    ),
    para(
      run(
        "The second result concerns the soil itself. Each spring we measured how much of the top layer moved downslope over the winter, using painted stones set in a line across every plot. On the open plots, a third of the stones had moved by more than a hand's width by April; under the ferns, only one stone in twenty had moved at all. The creeping stems seem to act as a net, and the litter above them as a blanket that keeps the frost from lifting the surface and letting it slide.",
      ),
    ),
    para(
      run(
        "The third result is the one we did not expect. In the second summer a long dry spell killed back the ferns on the upper third of the slope, and for the rest of that season those plots behaved like open ground: they dried quickly after rain, collected little litter in the autumn and lost stones over the following winter. What surprised us was how long the change lasted. Even in the third season, after the ferns had begun to return, ",
      ) +
        after(
          "the upper plots held water for barely half as long as the lower ones. A fern layer, it seems, takes years to build its mat of litter and stems, and far less time to lose it.",
        ),
    ),
    para(
      run(
        "Taken together, the counts suggest that the ferns on the ravine floor do quiet structural work. They slow the water, keep the soil in place and feed the litter that keeps both going. None of this is visible from the path, and none of it would show in a survey that counted only the trees. But when the ferns go, the ground beneath them changes quickly and recovers slowly, and that is worth knowing for anyone who manages a shaded slope through a run of dry summers.",
      ),
    ),
  ].join("");
  // With `footer`, a header of the writer's name and the page's number at its right, as an essay
  // carries one, and a centred footer: the course's name, or "Page n of m" whose count the file
  // stored as 1, as a program that never updates its fields leaves it.
  const frames = framesFor(
    footer
      ? [
          {
            kind: "header",
            type: "default",
            body: para(run("Quill ") + field("PAGE", "1"), undefined, '<w:jc w:val="right"/>'),
          },
          {
            kind: "footer",
            type: "default",
            body: para(
              footer === "course"
                ? run("Field Ecology 204 · Draft for review", ["i"])
                : run("Page ") + field("PAGE", "1") + run(" of ") + field("NUMPAGES", "1"),
              undefined,
              '<w:jc w:val="center"/>',
            ),
          },
        ]
      : [],
  );
  return zip(
    docxFiles({
      body,
      styles: essayStyles(),
      section: sectPr(12240, 15840, 1440, undefined, { refs: frames.refs }),
      rels: frames.rels,
      extra: frames.extra,
      deflate,
    }),
  );
}

/** A sans letter's styles: Calibri at 11 points, a little space after each paragraph. */
const letterStyles = () =>
  stylesWith(
    '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="80"/></w:pPr><w:rPr><w:sz w:val="28"/></w:rPr></w:style>',
  );

const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const centre = '<w:jc w:val="center"/>';
const right = '<w:jc w:val="right"/>';

/**
 * A three-page letter whose first page is different (`w:titlePg`): a letterhead over it, in the
 * Heading 1 style, and an address under it; on the pages after, a running head with the page's
 * number and a footer of "Page n of m", the count a field of its own.
 */
export function letterDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const frames = framesFor([
    {
      kind: "header",
      type: "first",
      body:
        para(
          run("Alder Creek Volunteers"),
          "Heading1",
          `${centre}<w:spacing w:before="0" w:after="0"/>`,
        ) +
        para(
          '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">Mill Lane Field Station · Alder Creek</w:t></w:r>',
          undefined,
          centre,
        ),
    },
    {
      kind: "footer",
      type: "first",
      body: para(
        '<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">A volunteer group of the Alder Creek watershed · alder-creek.example</w:t></w:r>',
        undefined,
        centre,
      ),
    },
    {
      kind: "header",
      type: "default",
      body: para(run("Autumn survey letter, page ") + field("PAGE", "2"), undefined, right),
    },
    {
      kind: "footer",
      type: "default",
      body: para(
        run("Page ") + field("PAGE", "2") + run(" of ") + field("NUMPAGES", "3"),
        undefined,
        centre,
      ),
    },
  ]);
  const body = [
    para(run("3 December 2026")),
    para(run("To every member of the survey crew,")),
    para(
      run(
        "Thank you for a good summer on the creek. Between June and September you took two hundred and twelve readings at the three sites, labelled every bottle at the bank, and kept the day sheets dry through two storms. This letter sets out what the autumn survey asks of you, when it runs, and what to bring.",
      ),
    ),
    para(
      run(
        "The autumn survey repeats the summer's readings at the footbridge, the orchard bend and the culvert, and adds a fourth site where the storm drain joins the creek below the ridge road. The road crew has agreed to show us where the drain begins.",
      ),
    ),
    pageBreak,
    para(run("When it runs"), "Heading1"),
    para(
      run(
        "The survey runs over the first two weekends of October. Each crew takes one morning at one site and reads it at nine, as in the summer, so that the two seasons can be compared reading by reading.",
      ),
    ),
    para(
      run(
        "If a storm of more than ten millimetres comes during the week before, the culvert crew reads its site again on the Monday after. A message goes round the evening before if that is needed.",
      ),
    ),
    para(run("What to bring"), "Heading1"),
    para(
      run(
        "Waders, gloves, a flask of water, the clipboard from the field station and a pencil, not a pen. Bottles, labels and the probe are in the station's cold store, in the crate marked for your site.",
      ),
    ),
    pageBreak,
    para(run("After the survey"), "Heading1"),
    para(
      run(
        "Bring the samples back to the station the same morning and leave the day sheet in the tray by the freezer. The results go out with the winter letter, with the summer's beside them.",
      ),
    ),
    para(run("With thanks from the survey leads,")),
    para(run("The Alder Creek Volunteers")),
  ].join("");
  return zip(
    docxFiles({
      body,
      styles: letterStyles(),
      section: sectPr(12240, 15840, 1440, undefined, { refs: frames.refs, titlePage: true }),
      rels: frames.rels,
      extra: frames.extra,
      deflate,
    }),
  );
}

/**
 * A four-page walking guide, set as a booklet on half-letter pages, whose even pages have their
 * own header and footer (`w:evenAndOddHeaders`): the guide's name and the page's number at the
 * outer edge of each odd page, the edition and the number at the outer edge of each even one.
 */
export function bookletDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const frames = framesFor(
    [
      {
        kind: "header",
        type: "default",
        body: para(run("Ridge Loop: A Walker's Guide", ["i"]), undefined, right),
      },
      {
        kind: "header",
        type: "even",
        body: para(run("Spring 2027 edition", ["i"])),
      },
      { kind: "footer", type: "default", body: para(simpleField("PAGE", "1"), undefined, right) },
      { kind: "footer", type: "even", body: para(simpleField("PAGE", "2")) },
    ],
    true,
  );
  const chapter = (title: string, text: string) => para(run(title), "Heading1") + para(run(text));
  const body = [
    chapter(
      "Before you set out",
      "The loop is eleven kilometres and climbs four hundred metres. Allow five hours with stops. The car park at the mill fills by nine on a fine Saturday; the bus from town stops at the lane end on the hour.",
    ),
    pageBreak,
    chapter(
      "The climb",
      "From the mill, the path follows the creek upstream through alder and hazel, crosses at the footbridge and turns up the spur by a line of old walls. The steepest part is the last half kilometre below the first outcrop.",
    ),
    pageBreak,
    chapter(
      "The ridge",
      "On top the path is broad and easy, with the valley on one side and the moor on the other. In mist, keep the wall on your left: it runs all the way to the cairn where the descent begins.",
    ),
    pageBreak,
    chapter(
      "Coming down",
      "From the cairn, the path drops through bracken to the fern gully and its bridge, then follows the old cart track back to the mill. The bridge has two new boards since the spring storms.",
    ),
  ].join("");
  return zip(
    docxFiles({
      body,
      styles: letterStyles(),
      section: sectPr(7920, 12240, 1080, undefined, { refs: frames.refs }),
      rels: frames.rels,
      extra: frames.extra,
      deflate,
    }),
  );
}

/**
 * A one-page crew notice with the crew's mark in its header, the page's number in its footer, and
 * a text box in its body, which the preview doesn't draw.
 */
export function noticeDocx(logoPng: Uint8Array, deflate?: (bytes: Uint8Array) => Uint8Array) {
  const frames = framesFor([
    {
      kind: "header",
      type: "default",
      body: para(
        picture("rPic1", "The crew's mark", 24, 24) + run("  North Ridge Trail Crew", ["b"]),
      ),
      media: { "mark.png": logoPng },
    },
    {
      kind: "footer",
      type: "default",
      body: para(run("Notice ") + field("PAGE", "1"), undefined, centre),
    },
  ]);
  const body = [
    para(run("Work day on the ridge path"), "Heading1"),
    para(
      run(
        "The crew meets at the lake car park at half past seven on Saturday 14 June to clear the ridge path of the winter's fallen branches and reset the steps below the cairn.",
      ),
    ),
    '<w:p><w:r><w:drawing><wp:anchor><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent><w:p><w:r><w:t>Call the crew lead if it rains.</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>',
    para(run("Bring gloves, water and a packed lunch. Tools are at the car park.")),
  ].join("");
  return zip(
    docxFiles({
      body,
      styles: letterStyles(),
      section: sectPr(12240, 15840, 1440, undefined, { refs: frames.refs }),
      rels: frames.rels,
      extra: frames.extra,
      deflate,
    }),
  );
}

/** A character style's run in `style`: Strong, Emphasis… */
const styled = (text: string, style: string) =>
  `<w:r><w:rPr><w:rStyle w:val="${style}"/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

/**
 * An essay whose bold and italic come from its styles, as Word applies them: Strong and Emphasis
 * character styles in its text, a Subtitle and a Quote paragraph style that set italic, a heading
 * style that sets italic over the bold headings have, and a paragraph style that turns bold off
 * inside a bold style. Times New Roman at 12 points, double spaced, US Letter.
 */
export function styledEssayDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const styles = stylesWith(
    '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="720"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:b/><w:i/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:right="720" w:firstLine="0"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Lead"><w:name w:val="Lead"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="LeadPlain"><w:name w:val="Lead Plain"/><w:basedOn w:val="Lead"/><w:rPr><w:b w:val="0"/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Emphasis"><w:name w:val="Emphasis"/><w:rPr><w:i/></w:rPr></w:style>',
  );
  const body = [
    para(run("Moss on the North Wall"), "Title"),
    para(run("A season of counts on the old field station"), "Subtitle"),
    para(
      run("Moss grows where little else will. On the station's north wall it covers ") +
        styled("forty square metres", "Strong") +
        run(" of stone that the sun never reaches, and it has done so, ") +
        styled("as far as anyone remembers", "Emphasis") +
        run(", since the wall was built."),
    ),
    para(run("What the counts show"), "Heading2"),
    para(
      run(
        "Each month we counted the cushions in four squares marked on the wall. The counts rose through the wet months and fell back only a little in the dry ones, which is ",
      ) +
        styled("not", "Emphasis") +
        run(" what we expected."),
    ),
    para(
      run(
        "A wall that stays damp is a wall that stays green. The moss does not mind the cold; it minds the sun.",
      ),
      "Quote",
    ),
    para(run("The crew's lead note, bold by its style."), "Lead"),
    para(run("The same note in a style based on it that turns bold off."), "LeadPlain"),
  ].join("");
  return zip(docxFiles({ body, styles, section: sectPr(12240, 15840, 1440), deflate }));
}

/**
 * Lists whose levels sit where their numbering puts them: a numbered list three levels deep, each
 * level further in with its number hanging before its text; a bulleted list whose bullets sit at
 * the margin; and an item whose own indent moves it further in than its level.
 */
export function numberedListDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const lvl = (at: number, format: string, text: string, left: number, hanging: number) =>
    `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:pPr><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr></w:lvl>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
<w:abstractNum w:abstractNumId="0">${lvl(0, "decimal", "%1.", 720, 360)}${lvl(1, "lowerLetter", "%2)", 1440, 360)}${lvl(2, "lowerRoman", "%3.", 2160, 540)}</w:abstractNum>
<w:abstractNum w:abstractNumId="1">${lvl(0, "bullet", "•", 360, 360)}${lvl(1, "bullet", "o", 1080, 360)}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
  const body = [
    para(run("Spring work on the ridge loop"), "Heading1"),
    item("Clear the path below the cairn.", 1),
    item("Cut back the bracken on both sides.", 1, 1),
    item("Rake the cuttings off the path.", 1, 1),
    item("Leave the rakes at the stile.", 1, 2),
    item("Count them back in at the end of the day.", 1, 2),
    item("Reset the steps by the fern gully.", 1),
    item("Replace the two cracked boards on the bridge.", 1, 1),
    para(
      run("This item's own indent puts it further in than its level."),
      undefined,
      '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="1440" w:hanging="720"/>',
    ),
    para(run("What to bring"), "Heading1"),
    item("Gloves and water.", 2),
    item("A packed lunch.", 2),
    item("Something to sit on at the top.", 2, 1),
  ].join("");
  return zip(docxFiles({ body, numbering, section: sectPr(12240, 15840, 1440), deflate }));
}

/**
 * Tables drawn with their own borders: one in a grid style, one with only a thick top and bottom
 * and a line under its header row, one whose borders are all none, one with a double outside
 * border and dotted lines between its rows, and one that gives no border settings at all.
 */
export function borderedTablesDocx(deflate?: (bytes: Uint8Array) => Uint8Array) {
  const edge = (name: string, val: string, sz: number) =>
    `<w:${name} w:val="${val}" w:sz="${sz}" w:space="0" w:color="auto"/>`;
  const all = (val: string, sz: number) =>
    ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map((name) => edge(name, val, sz))
      .join("");
  const styles = stylesWith(
    "",
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr></w:style>' +
      `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${all("single", 4)}</w:tblBorders></w:tblPr></w:style>`,
  );
  /** A table of rows of cell texts, with `tblPr` inside its settings and `head` on header cells. */
  const bordered = (rows: string[][], tblPr: string, head = "") =>
    `<w:tbl><w:tblPr>${tblPr}</w:tblPr>${rows
      .map(
        (cells, index) =>
          `<w:tr>${index === 0 ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells
            .map(
              (cell) =>
                `<w:tc>${index === 0 && head ? `<w:tcPr><w:tcBorders>${head}</w:tcBorders></w:tcPr>` : ""}${para(index === 0 ? run(cell, ["b"]) : run(cell))}</w:tc>`,
            )
            .join("")}</w:tr>`,
      )
      .join("")}</w:tbl>`;
  const readings = [
    ["Site", "Temperature", "Nitrate"],
    ["Footbridge", "14.2 °C", "0.8 mg/L"],
    ["Orchard bend", "12.9 °C", "0.6 mg/L"],
    ["Culvert", "16.4 °C", "2.1 mg/L"],
  ];
  const body = [
    para(run("In the grid style"), "Heading1"),
    bordered(readings, '<w:tblStyle w:val="TableGrid"/>'),
    para(run("A thick top and bottom, a line under the header"), "Heading1"),
    bordered(
      readings,
      `<w:tblBorders>${edge("top", "single", 18)}${edge("bottom", "single", 18)}${edge("left", "nil", 0)}${edge("right", "nil", 0)}${edge("insideH", "nil", 0)}${edge("insideV", "nil", 0)}</w:tblBorders>`,
      edge("bottom", "single", 8),
    ),
    para(run("No borders"), "Heading1"),
    bordered(readings, `<w:tblBorders>${all("none", 0)}</w:tblBorders>`),
    para(run("A double edge and dotted rows"), "Heading1"),
    bordered(
      readings,
      `<w:tblBorders>${edge("top", "double", 6)}${edge("left", "double", 6)}${edge("bottom", "double", 6)}${edge("right", "double", 6)}${edge("insideH", "dotted", 4)}${edge("insideV", "nil", 0)}</w:tblBorders>`,
    ),
    para(run("No border settings"), "Heading1"),
    table(readings),
  ].join("");
  return zip(docxFiles({ body, styles, section: sectPr(12240, 15840, 1440), deflate }));
}
