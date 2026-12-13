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
}: {
  body: string;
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
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W} ${R} ${DRAWING}><w:body>${body}<w:sectPr/></w:body></w:document>`,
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
    { name: "word/styles.xml", data: STYLES },
    { name: "word/numbering.xml", data: NUMBERING },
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
