// F-650: a Word document a bot hands over is read into a tree of plain kinds, within bounds, and
// nothing in it runs or loads. The documents are made up (docx-fixtures.ts).
import {
  MAX_DOCX_BLOCKS,
  MAX_DOCX_CELLS,
  MAX_DOCX_CHARS,
  MAX_DOCX_ENTRIES,
  MAX_DOCX_ENTRY_BYTES,
  MAX_DOCX_NESTING,
  MAX_DOCX_PICTURES,
  MAX_DOCX_UNPACKED_BYTES,
  MAX_DOCX_XML_DEPTH,
  type ChatFile,
} from "@clawtrate/core";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { bodyOf, typeWords } from "../src/work/artifact.ts";
import { contentPhase } from "../src/work/ArtifactReader.tsx";
import { readDocxPhase } from "../src/work/docx/DocxBody.tsx";
import { wordCover } from "../src/work/docx/DocxCover.tsx";
import {
  formatNumber,
  readDocx,
  resolveTarget,
  safeHref,
  type Block,
  type DocxDocument,
  type Inline,
} from "../src/work/docx/docx.ts";
import { DOCX_WORDS } from "../src/work/docx/words.ts";
import { parseXml, XmlRefused } from "../src/work/docx/xml.ts";
import { openZip, ZipRefused } from "../src/work/docx/zip.ts";
import { PPTX_WORDS } from "../src/work/pptx/words.ts";
import { XLSX_WORDS } from "../src/work/xlsx/words.ts";
import {
  annotatedDocx,
  docxFiles,
  hostileDocx,
  longDocx,
  para,
  picture,
  pngHeader,
  reportDocx,
  run,
  trailContactsDocx,
  zip,
} from "./docx-fixtures.ts";

const deflate = (bytes: Uint8Array) => new Uint8Array(deflateRawSync(bytes));
/** A 1 × 1 PNG. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

/** Every inline of the document, in order, through links. */
function inlinesOf(blocks: Block[]): Inline[] {
  const out: Inline[] = [];
  const inline = (each: Inline) => {
    out.push(each);
    if (each.kind === "link") each.content.forEach(inline);
  };
  const walk = (block: Block) => {
    if (block.kind === "heading" || block.kind === "paragraph") block.content.forEach(inline);
    if (block.kind === "list")
      for (const item of block.items) {
        item.content.forEach(inline);
        item.lists.forEach(walk);
      }
    if (block.kind === "table")
      for (const row of block.rows) for (const cell of row.cells) cell.blocks.forEach(walk);
  };
  blocks.forEach(walk);
  return out;
}
const textOf = (blocks: Block[]) =>
  inlinesOf(blocks)
    .map((each) => (each.kind === "text" ? each.text : ""))
    .join("");

/** Every kind in the tree, blocks and inlines, and every key any of its objects has. */
function shapeOf(doc: DocxDocument) {
  const kinds = new Set<string>();
  const keys = new Set<string>();
  const visit = (value: unknown) => {
    if (value instanceof Uint8Array || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(visit);
    for (const [key, each] of Object.entries(value)) {
      keys.add(key);
      if (key === "kind") kinds.add(each as string);
      visit(each);
    }
  };
  visit(doc);
  return { kinds, keys };
}

describe("a Word document read into plain kinds", () => {
  it("#1517: a Word preview uses the internal main document or the usual part when only an external reference exists", async () => {
    const type =
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
    const document = (text: string) =>
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${para(run(text))}</w:body></w:document>`;
    const read = async (internal: string) =>
      readDocx(
        zip([
          {
            name: "_rels/.rels",
            data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="r1" Type="${type}" Target="draft.xml" TargetMode="External"/>
              ${internal}
            </Relationships>`,
          },
          { name: "draft.xml", data: document("Draft") },
          { name: "word/report.xml", data: document("Report") },
          { name: "word/document.xml", data: document("Notes") },
        ]),
      );

    const named = await read(`<Relationship Id="r2" Type="${type}" Target="word/report.xml"/>`);
    expect(textOf(named.blocks)).toBe("Report");
    expect(textOf((await read("")).blocks)).toBe("Notes");
  });

  it("#1517: an unfinished field in one Word footnote leaves the next note readable", async () => {
    const body = para('<w:r><w:footnoteReference w:id="1"/><w:footnoteReference w:id="2"/></w:r>');
    const footnotes = `
      <w:footnote w:id="1">${para(run("North") + '<w:r><w:fldChar w:fldCharType="begin"/></w:r>')}</w:footnote>
      <w:footnote w:id="2">${para(run("South"))}</w:footnote>`;
    const doc = await readDocx(zip(docxFiles({ body, footnotes })));
    expect(doc.notes.map((note) => textOf(note.blocks))).toEqual(["North", "South"]);
  });

  it("F-650: a report gives each kind: headings, marks, lists with their numbers and levels, a table, a picture, a link, a page break, a note", async () => {
    const doc = await readDocx(reportDocx(PNG, deflate));
    const [title, intro, found, bullets] = doc.blocks;
    expect(title).toEqual({
      kind: "heading",
      level: 1,
      content: [{ kind: "text", text: "Trail maintenance report", marks: {} }],
      title: true,
    });
    expect(found).not.toHaveProperty("title");
    expect(intro?.kind === "paragraph" && intro.content).toEqual([
      expect.objectContaining({ text: expect.stringContaining("spring walk"), marks: {} }),
      { kind: "text", text: "Two bridges", marks: { bold: true } },
      expect.objectContaining({ marks: {} }),
      { kind: "text", text: "one sign", marks: { italic: true } },
      expect.objectContaining({ marks: {} }),
      { kind: "text", text: "missing", marks: { underline: true } },
      expect.objectContaining({ marks: {} }),
      { kind: "text", text: "06:30", marks: { strike: true } },
      expect.objectContaining({ marks: {} }),
      { kind: "note", number: 1 },
    ]);
    expect(found).toMatchObject({ kind: "heading", level: 1 });
    // A bulleted list with a second level under its first item.
    expect(bullets).toMatchObject({ kind: "list", ordered: false });
    if (bullets?.kind !== "list") throw new Error("a list");
    expect(bullets.items.map((each) => each.label)).toEqual(["•", "•", "•"]);
    expect(bullets.items[0]!.lists[0]!.items.map((each) => each.label)).toEqual(["◦"]);
    // A numbered list: its numbers as the document counts them, each level its own format.
    const numbered = doc.blocks.find(
      (each): each is Extract<Block, { kind: "list" }> => each.kind === "list" && each.ordered,
    )!;
    expect(numbered.items.map((each) => each.label)).toEqual(["1.", "2."]);
    expect(numbered.items[0]!.lists[0]!.items.map((each) => each.label)).toEqual(["1.a)", "1.b)"]);
    expect(doc.blocks.find((each) => each.kind === "heading" && each.level === 2)).toBeTruthy();
    const costs = doc.blocks.find((each) => each.kind === "table");
    if (costs?.kind !== "table") throw new Error("a table");
    expect(costs.rows.map((row) => row.header)).toEqual([true, false, false, false]);
    expect(costs.rows.map((row) => row.cells.map((cell) => textOf(cell.blocks)))).toEqual([
      ["Item", "Count", "Cost"],
      ["Boards", "2", "64.00"],
      ["Rail screws", "12", "9.60"],
      ["Sign", "1", "38.00"],
    ]);
    const inlines = inlinesOf(doc.blocks);
    expect(inlines.find((each) => each.kind === "picture")).toEqual({
      kind: "picture",
      picture: 0,
      alt: "The fern gully bridge, with its two cracked boards",
      width: 320,
    });
    expect(doc.pictures).toEqual([{ type: "image/png", bytes: PNG }]);
    expect(inlines.find((each) => each.kind === "link")).toEqual({
      kind: "link",
      href: "https://trails.example/ridge-loop",
      content: [{ kind: "text", text: "the trail page", marks: {} }],
    });
    expect(doc.blocks.filter((each) => each.kind === "page")).toHaveLength(1);
    expect(doc.notes).toEqual([
      {
        number: 1,
        blocks: [
          {
            kind: "paragraph",
            content: [
              { kind: "text", text: " The time changed at the club meeting in March.", marks: {} },
            ],
          },
        ],
      },
    ]);
    expect(doc.left).toEqual([]);
    expect(doc.cut).toBe(false);
    expect(DOCX_WORDS.left(doc.left)).toBeNull();
  });

  it("F-650: a script, an event attribute, a frame, an object and an outside picture give nothing but text", async () => {
    const doc = await readDocx(hostileDocx(deflate));
    const { kinds, keys } = shapeOf(doc);
    // Only the app's own kinds, and only their own keys: nothing of the file's markup or attributes.
    for (const kind of kinds)
      expect([
        "heading",
        "paragraph",
        "list",
        "table",
        "page",
        "text",
        "break",
        "link",
        "picture",
        "note",
      ]).toContain(kind);
    for (const key of keys)
      expect([
        "blocks",
        "notes",
        "pictures",
        "left",
        "cut",
        "kind",
        "level",
        "content",
        "text",
        "marks",
        "href",
        "picture",
        "alt",
        "width",
        "number",
        "ordered",
        "items",
        "label",
        "lists",
        "rows",
        "header",
        "title",
        "cells",
        "span",
        "type",
        "bytes",
        "bold",
        "italic",
        "underline",
        "strike",
        "sup",
        "sub",
        // How it is laid out: bounded numbers and named choices only.
        "sections",
        "section",
        "width",
        "height",
        "top",
        "right",
        "bottom",
        "look",
        "align",
        "line",
        "rule",
        "value",
        "before",
        "after",
        "start",
        "end",
        "first",
        "size",
        "family",
      ]).toContain(key);
    const text = textOf(doc.blocks);
    // What looks like markup is the text it is.
    expect(text).toContain('<script>alert("x")</script>');
    expect(text).toContain('<img src=x onerror="alert(1)">');
    expect(text).toContain("Plain words");
    // Another namespace's elements, a field's code, a deleted change and a text box give nothing.
    for (const absent of [
      "Framed",
      "INCLUDEPICTURE",
      "CODE AS TEXT",
      "Deleted words",
      "Deleted as text",
      "Boxed",
    ])
      expect(text).not.toContain(absent);
    expect(text).toContain("the field's stored result");
    expect(text).toContain("Inserted words");
    // A link to a script address is its text, with no address; a picture outside is never loaded.
    expect(inlinesOf(doc.blocks).find((each) => each.kind === "link")).toEqual({
      kind: "link",
      href: null,
      content: [{ kind: "text", text: "press here", marks: {} }],
    });
    expect(doc.pictures).toEqual([]);
    expect(doc.left).toEqual([
      "changes",
      "comments",
      "text-boxes",
      "charts",
      "objects",
      "linked-pictures",
      "macros",
    ]);
    expect(DOCX_WORDS.left(doc.left)).toBe(
      "Tracked changes are shown as accepted. This preview leaves out its comments, text boxes, charts, embedded objects and pictures kept outside the file. Its macros never run here.",
    );
  });

  it("F-650: a link accepts only an http, https or mailto address", () => {
    expect(safeHref("https://trails.example/a b")).toBeNull();
    expect(safeHref("https://trails.example/map")).toBe("https://trails.example/map");
    expect(safeHref("mailto:?subject=Ridge%20loop")).toBe("mailto:?subject=Ridge%20loop");
    for (const target of [
      "javascript:alert(1)",
      "file:///etc/hosts",
      "data:text/html,x",
      "media/a.png",
    ])
      expect(safeHref(target)).toBeNull();
  });

  it("#1517: Word shows the email address beside its label as plain text", async () => {
    const doc = await readDocx(trailContactsDocx());
    expect(doc.blocks.map((block) => textOf([block]))).toEqual([
      "Trail contacts",
      "Trail crew (crew@trails.example)",
      "Map updates go to the crew.",
    ]);
    expect(inlinesOf(doc.blocks).find((each) => each.kind === "link")?.href).toBeNull();
  });

  it("#8916: symbols, emoji, form ticks and choices and words with a reading guide stay in the text", async () => {
    const symbol = (font: string, char: string) =>
      `<w:r><w:sym w:font="${font}" w:char="${char}"/></w:r>`;
    const form = (data: string) =>
      `<w:r><w:fldChar w:fldCharType="begin"><w:ffData>${data}</w:ffData></w:fldChar></w:r>` +
      '<w:r><w:instrText> FORM </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const stored = (data: string, result: string) =>
      form(data).replace(
        '<w:r><w:fldChar w:fldCharType="end"/>',
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}$&`,
      );
    const south =
      '<w:ddList><w:result w:val="1"/><w:listEntry w:val="North"/><w:listEntry w:val="South"/></w:ddList>';
    const box = (state: string) => form(`<w:checkBox><w:sizeAuto/>${state}</w:checkBox>`);
    const list = (picked: string) =>
      form(
        `<w:ddList>${picked}<w:listEntry w:val="North"/><w:listEntry w:val="South"/></w:ddList>`,
      );
    const emoji =
      '<w:r xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w16se="http://schemas.microsoft.com/office/word/2015/wordml/symex"><mc:AlternateContent>' +
      '<mc:Choice Requires="w16se"><w16se:symEx w16se:font="Segoe UI Emoji" w16se:char="1F600"/></mc:Choice>' +
      "<mc:Fallback><w:t>\u{1F600}</w:t></mc:Fallback></mc:AlternateContent></w:r>";
    const reading =
      "<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>とうきょう</w:t></w:r></w:rt>" +
      "<w:rubyBase><w:r><w:t>東京</w:t></w:r></w:rubyBase></w:ruby></w:r>";
    const read = (body: string) => readDocx(zip(docxFiles({ body })));
    const doc = await read(
      [
        run("10 ") + symbol("Symbol", "F06D") + run("g, ") + symbol("Symbol", "B3") + run(" 18"),
        run("Q1 ") + symbol("Wingdings", "F0E0") + run(" Q2") + symbol("Calibri", "00BD"),
        box('<w:default w:val="0"/><w:checked/>') + run(" Yes ") + box("") + run(" No"),
        box('<w:default w:val="1"/>') + run(" Later"),
        list('<w:result w:val="1"/>') + run(", ") + list(""),
        list('<w:result w:val="2"/><w:default w:val="1"/>'),
        stored(south, run("So") + run("uth")) + run(", ") + stored(south, "") + run("."),
        run("Done ") + emoji + reading,
      ]
        .map((runs) => para(runs))
        .join(""),
    );
    expect(doc.blocks.map((block) => textOf([block]))).toEqual([
      "10 μg, ≥ 18",
      "Q1 → Q2½",
      "☒ Yes ☐ No",
      "☒ Later",
      "South, North",
      "South",
      "South, South.",
      "Done \u{1F600}東京",
    ]);
    expect(doc.left).toEqual([]);

    const unknown = await read(para(run("Use ") + symbol("Webdings", "F021")));
    expect(textOf(unknown.blocks)).toBe("Use \uFFFD");
    expect(DOCX_WORDS.left(unknown.left)).toBe(
      "This preview leaves out its symbols it can't draw.",
    );
  });

  it("#1517: Word omits email links with only hidden, deleted or field code runs", async () => {
    const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
    const mail = (label: string) => `<w:hyperlink r:id="mail">${label}</w:hyperlink>`;
    const hidden = run("Hidden", ["vanish"]);
    const deleted = "<w:del><w:r><w:delText>Deleted</w:delText></w:r></w:del>";
    const code =
      '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>DATE</w:instrText>' +
      '<w:fldChar w:fldCharType="end"/></w:r>';
    const doc = await readDocx(
      zip(
        docxFiles({
          body:
            para(run("Before") + mail(hidden) + mail(deleted) + mail(code) + run(" after")) +
            para(mail(hidden + run("Trail crew") + deleted)) +
            para(mail(picture("rPic1", "Crew badge", 20, 20))),
          rels: [["mail", type, "mailto:crew@trails.example", true]],
          media: { "badge.png": PNG },
        }),
      ),
    );
    expect(doc.blocks.map((block) => textOf([block]))).toEqual([
      "Before after",
      "Trail crew (crew@trails.example)",
      " (crew@trails.example)",
    ]);
    const inlines = inlinesOf(doc.blocks);
    expect(inlines.filter((each) => each.kind === "link")).toHaveLength(2);
    expect(inlines.find((each) => each.kind === "picture")).toMatchObject({ alt: "Crew badge" });
  });

  it("#1517: an email label split across styled runs or pages shows the address once", async () => {
    const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
    const mail = (label: string) => para(`<w:hyperlink r:id="mail">${label}</w:hyperlink>`);
    const doc = await readDocx(
      zip(
        docxFiles({
          body:
            mail(run("crew", ["b"]) + run("@trails.example")) +
            mail(run("MAILTO:crew@trails.example")) +
            mail(run("Trail") + '<w:r><w:br w:type="page"/></w:r>' + run(" crew")),
          rels: [["mail", type, "MAILTO:crew@trails.example", true]],
        }),
      ),
    );
    const links = inlinesOf(doc.blocks).filter((each) => each.kind === "link");
    expect(links.every((link) => link.href === null)).toBe(true);
    expect(links[0]?.content[0]).toMatchObject({ text: "crew", marks: { bold: true } });
    expect(doc.blocks.map((block) => textOf([block]))).toEqual([
      "crew@trails.example",
      "MAILTO:crew@trails.example",
      "Trail",
      "",
      " crew (crew@trails.example)",
    ]);
  });

  it("F-650: a link that carries a user name or password opens nothing", () => {
    /** The made-up address with a user name, a password or both put in it. */
    const carrying = (username: string, password: string) => {
      const url = new URL("https://trails.example/map");
      url.username = username;
      url.password = password;
      return url.href;
    };
    for (const target of [
      carrying("ranger", "ridge"),
      carrying("ranger", ""),
      carrying("", "ridge"),
    ])
      expect(safeHref(target), target).toBeNull();
    expect(safeHref("https://trails.example/map")).toBe("https://trails.example/map");
  });

  it("#1558: Word masks a refused address across runs and pages and keeps a descriptive label", async () => {
    const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
    const link = (label: string) => para(`<w:hyperlink r:id="map">${label}</w:hyperlink>`);
    for (const [name, password] of [
      ["ranger", "ridge"],
      ["ranger", ""],
      ["", "ridge"],
    ] as const) {
      const url = new URL("https://trails.example/map");
      url.username = name;
      url.password = password;
      const split = url.href.indexOf("@") - 2;
      const doc = await readDocx(
        zip(
          docxFiles({
            body:
              link(run(url.href)) +
              link(run(url.href.replace("https:", "HTTPS:"))) +
              link(run(`Map: ${url.href} (${url.href})`)) +
              link(
                run(url.href.slice(0, split), ["b"]) +
                  '<w:r><w:br w:type="page"/></w:r>' +
                  run(url.href.slice(split)),
              ) +
              link(run("Trail map: trailranger@trails.example")),
            rels: [["map", type, url.href, true]],
          }),
        ),
      );
      const masked = "https://…@trails.example/map";
      expect(doc.blocks.map((block) => textOf([block]))).toEqual([
        masked,
        masked.replace("https:", "HTTPS:"),
        `Map: ${masked} (${masked})`,
        "https://…",
        "",
        "@trails.example/map",
        "Trail map: trailranger@trails.example",
      ]);
      expect(
        inlinesOf(doc.blocks)
          .filter((each) => each.kind === "link")
          .every((each) => each.href === null),
      ).toBe(true);
    }
  });

  it("F-650: a table's rows and cells inside content controls show; a row deleted by a tracked change doesn't", async () => {
    const cell = (text: string) => `<w:tc>${para(run(text))}</w:tc>`;
    const body = `<w:tbl>
      <w:tr>${cell("Trail")}${cell("Crew")}</w:tr>
      <w:sdt><w:sdtContent><w:tr>${cell("Ridge loop")}<w:sdt><w:sdtContent>${cell("North")}</w:sdtContent></w:sdt></w:tr></w:sdtContent></w:sdt>
      <w:customXml><w:tr>${cell("Old mill")}${cell("South")}</w:tr></w:customXml>
      <w:tr><w:trPr><w:del w:id="1" w:author="A" w:date="2026-05-01T00:00:00Z"/></w:trPr>${cell("Closed path")}${cell("None")}</w:tr>
    </w:tbl>`;
    const doc = await readDocx(zip(docxFiles({ body, deflate })));
    const tableBlock = doc.blocks.find((block) => block.kind === "table");
    if (tableBlock?.kind !== "table") throw new Error("no table");
    const texts = tableBlock.rows.map((row) =>
      row.cells.map((each) =>
        each.blocks
          .flatMap((block) => (block.kind === "paragraph" ? block.content : []))
          .map((inline) => (inline.kind === "text" ? inline.text : ""))
          .join(""),
      ),
    );
    expect(texts).toEqual([
      ["Trail", "Crew"],
      ["Ridge loop", "North"],
      ["Old mill", "South"],
    ]);
    expect(doc.left).toContain("changes");
  });

  it("#1517: a Word table drops a column deleted with Track Changes and keeps cells deleted only in earlier properties", async () => {
    const cell = (text: string, properties = "") =>
      `<w:tc><w:tcPr>${properties}</w:tcPr>${para(run(text))}</w:tc>`;
    const deleted = (id: number) => `<w:cellDel w:id="${id}" w:author="Editor"/>`;
    const previous = `<w:tcPrChange w:id="3" w:author="Editor"><w:tcPr>${deleted(4)}</w:tcPr></w:tcPrChange>`;
    const body = `<w:tbl>
      <w:tr>${cell("Trail")}${cell("Crew", deleted(1))}${cell("Day")}</w:tr>
      <w:tr>${cell("Ridge loop")}${cell("North", deleted(2))}${cell("Monday", previous)}</w:tr>
    </w:tbl>`;
    const doc = await readDocx(zip(docxFiles({ body, deflate })));
    const table = doc.blocks.find((block) => block.kind === "table");
    expect(table?.rows.map((row) => row.cells.map((each) => textOf(each.blocks)))).toEqual([
      ["Trail", "Day"],
      ["Ridge loop", "Monday"],
    ]);
    expect(DOCX_WORDS.left(doc.left)).toBe("Tracked changes are shown as accepted.");
  });

  it("F-650: a paragraph set to start a page starts one, except the document's first", async () => {
    const before = "<w:pageBreakBefore/>";
    const body = [
      para(run("Spring repairs"), undefined, before),
      para(run("The bridge")),
      para(run("The rota"), undefined, before),
      para(run("Kept with it"), undefined, '<w:pageBreakBefore w:val="0"/>'),
    ].join("");
    const doc = await readDocx(zip(docxFiles({ body, deflate })));
    expect(doc.blocks.map((block) => block.kind)).toEqual([
      "paragraph",
      "paragraph",
      "page",
      "paragraph",
      "paragraph",
    ]);
  });

  it("F-650: a paragraph's style can start a page; its own setting wins over its style's", async () => {
    const files = docxFiles({
      body: [
        para(run("Spring repairs")),
        para(run("The bridge"), "Chapter"),
        para(run("Kept with it"), "Chapter", '<w:pageBreakBefore w:val="0"/>'),
        para(run("The rota"), "Section"),
      ].join(""),
      deflate,
    }).map((file) =>
      file.name === "word/styles.xml"
        ? {
            ...file,
            data: String(file.data).replace(
              "</w:styles>",
              '<w:style w:type="paragraph" w:styleId="Chapter"><w:name w:val="Chapter"/><w:pPr><w:pageBreakBefore/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Section"><w:name w:val="Section"/><w:basedOn w:val="Chapter"/></w:style></w:styles>',
            ),
          }
        : file,
    );
    const doc = await readDocx(zip(files));
    expect(doc.blocks.map((block) => block.kind)).toEqual([
      "paragraph",
      "page",
      "paragraph",
      "paragraph",
      "page",
      "paragraph",
    ]);
  });

  it("#1558: an inline page break uses one block and leaves room for the last paragraph", async () => {
    const body =
      para(run("x")).repeat(MAX_DOCX_BLOCKS - 2) +
      para('<w:r><w:br w:type="page"/></w:r>' + run("Last"));
    const doc = await readDocx(zip(docxFiles({ body, deflate })));
    expect(doc.blocks).toHaveLength(MAX_DOCX_BLOCKS);
    expect(doc.blocks.at(-2)?.kind).toBe("page");
    expect(textOf(doc.blocks.slice(-1))).toBe("Last");
    expect(doc.cut).toBe(false);
  });

  it("F-650: a page break is charged once: one at the bound still leaves room for its paragraph", async () => {
    const body =
      para(run("x")).repeat(MAX_DOCX_BLOCKS - 2) +
      para(run("Last"), undefined, "<w:pageBreakBefore/>");
    const doc = await readDocx(zip(docxFiles({ body, deflate })));
    expect(doc.blocks).toHaveLength(MAX_DOCX_BLOCKS);
    expect(doc.blocks.at(-2)?.kind).toBe("page");
    const last = doc.blocks.at(-1);
    expect(
      last?.kind === "paragraph" &&
        last.content.map((each) => (each.kind === "text" ? each.text : "")).join(""),
    ).toBe("Last");
    expect(doc.cut).toBe(false);
  }, 60_000);

  it("F-650: a part's target is a key of the zip, never a path outside it", () => {
    expect(resolveTarget("word/document.xml", "media/image1.png")).toBe("word/media/image1.png");
    expect(resolveTarget("word/document.xml", "../customXml/item.xml")).toBe("customXml/item.xml");
    expect(resolveTarget("word/document.xml", "../../../../etc/hosts")).toBe("etc/hosts");
    expect(resolveTarget("", "/word/document.xml")).toBe("word/document.xml");
  });

  it("F-650: list numbers in their level's format", () => {
    expect([1, 2, 26, 27].map((n) => formatNumber(n, "lowerLetter"))).toEqual([
      "a",
      "b",
      "z",
      "aa",
    ]);
    expect([4, 9, 14].map((n) => formatNumber(n, "upperRoman"))).toEqual(["IV", "IX", "XIV"]);
    expect(formatNumber(7, "decimalZero")).toBe("07");
  });
});

describe("a Word document's XML", () => {
  it("F-650: a DOCTYPE is refused before anything is read, so no entity is ever declared or expanded", () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE w [<!ENTITY a "aaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><w:document xmlns:w="x">&b;</w:document>`;
    expect(() => parseXml(bomb)).toThrow(new XmlRefused("doctype"));
    expect(() => parseXml('<w:t xmlns:w="x">&outside;</w:t>')).toThrow(XmlRefused);
    expect(parseXml("<t>&lt;&amp;&#65;&#x42;</t>").children).toEqual(["<&AB"]);
  });

  it("F-650: past its depth a part is refused", () => {
    const deep = (n: number) => `${"<a>".repeat(n)}${"</a>".repeat(n)}`;
    expect(() => parseXml(deep(MAX_DOCX_XML_DEPTH))).not.toThrow();
    expect(() => parseXml(deep(MAX_DOCX_XML_DEPTH + 2))).toThrow(XmlRefused);
  });

  it("F-650: names are read by their namespace, whatever prefix the file chose", () => {
    const node = parseXml(
      '<x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><x:body/><y:body xmlns:y="urn:elsewhere"/></x:document>',
    );
    expect(node.name).toBe("w:document");
    expect(node.children.map((each) => (typeof each === "string" ? each : each.name))).toEqual([
      "w:body",
      "?:body",
    ]);
  });
});

describe("a Word document's zip, bounded", () => {
  const tiny = (name: string, size?: number) => ({ name, data: "x", declaredSize: size });

  it("F-650: before anything inflates, its directory is checked: entries, each entry's size and the total", () => {
    expect(() =>
      openZip(zip(Array.from({ length: MAX_DOCX_ENTRIES }, (_, n) => tiny(`e${n}`)))),
    ).not.toThrow();
    expect(() =>
      openZip(zip(Array.from({ length: MAX_DOCX_ENTRIES + 1 }, (_, n) => tiny(`e${n}`)))),
    ).toThrow("too many entries");
    expect(() => openZip(zip([tiny("big", MAX_DOCX_ENTRY_BYTES + 1)]))).toThrow("entry too large");
    const third = Math.floor(MAX_DOCX_UNPACKED_BYTES / 3) + 1;
    expect(() => openZip(zip([tiny("a", third), tiny("b", third), tiny("c", third)]))).toThrow(
      "too large unpacked",
    );
    expect(() => openZip(zip([tiny("same"), tiny("same")]))).toThrow("duplicate entry");
  });

  it("F-650: while inflating, an entry that unpacks past what its directory said is stopped there", async () => {
    // Its directory says 1 KB; it holds 20 MiB of zeros.
    const lie = zip([
      {
        name: "word/document.xml",
        data: new Uint8Array(20 * 1_048_576),
        deflate,
        declaredSize: 1_024,
      },
    ]);
    await expect(openZip(lie).read("word/document.xml")).rejects.toThrow("unpacks past its bound");
    await expect(readDocx(lie)).rejects.toThrow();
    // A stored entry that isn't the size it says isn't read either.
    const stored = zip([{ name: "a", data: "abcdef", declaredSize: 3 }]);
    await expect(openZip(stored).read("a")).rejects.toThrow(ZipRefused);
  });

  it("#1517: Word accepts 100 megapixels and omits larger or unreadable pictures", async () => {
    const limit = pngHeader(10_000, 10_000);
    const doc = await readDocx(
      zip(
        docxFiles({
          body: para(
            [1, 2, 3, 4, 5].map((n) => picture(`rPic${n}`, "Map", 20, 20)).join("") + run("End"),
          ),
          media: {
            "limit.png": limit,
            "over.png": pngHeader(10_001, 10_000),
            "empty.png": pngHeader(0, 1),
            "short.png": limit.slice(0, 23),
            "small.png": PNG,
          },
        }),
      ),
    );
    expect(doc.pictures.map((each) => each && each.bytes)).toEqual([limit, null, null, null, PNG]);
    expect(doc.left).toEqual(["other-pictures"]);
    expect(textOf(doc.blocks)).toBe("End");
    expect(doc.cut).toBe(false);
  });

  it("#1517: the Library cover never decodes an oversized Word picture", async () => {
    const decode = vi.fn().mockRejectedValue(new Error("No canvas"));
    vi.stubGlobal("createImageBitmap", decode);
    try {
      const cover = (bytes: Uint8Array) =>
        wordCover(bytes, new AbortController().signal, (data) => readDocx(data));
      const face = await cover(trailContactsDocx());
      expect(face?.doc.pictures).toEqual([null]);
      expect(decode).not.toHaveBeenCalled();
      await cover(reportDocx(PNG));
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("F-650: a picture over its own bound is not drawn, and the document still is", async () => {
    // A PNG's start, then more than `MAX_PICTURE_BYTES` in all.
    const overSized = new Uint8Array(5_242_881);
    overSized.set(PNG);
    const files = docxFiles({
      body: para(picture("rPic1", "big", 10, 10)),
      media: { "image1.png": overSized },
      deflate,
    });
    const doc = await readDocx(zip(files));
    expect(doc.pictures).toEqual([null]);
    expect(doc.left).toEqual(["other-pictures"]);
  });
});

describe("a Word document's tree, bounded", () => {
  it("F-650: past its blocks a document is cut, and says so", async () => {
    const doc = await readDocx(longDocx(MAX_DOCX_BLOCKS + 5, deflate));
    expect(doc.blocks).toHaveLength(MAX_DOCX_BLOCKS);
    expect(doc.cut).toBe(true);
    expect(DOCX_WORDS.cut).toBe(
      "This preview shows the first part of the document, the most it draws; Save gives the whole file.",
    );
    expect((await readDocx(longDocx(MAX_DOCX_BLOCKS, deflate))).cut).toBe(false);
  });

  it("#1558: a Word preview cut partway through a repeated login hides the whole login", async () => {
    const url = new URL("https://trails.example/map");
    url.username = "ranger";
    url.password = "ridge";
    const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
    const read = async (label: string, room: number) =>
      readDocx(
        zip(
          docxFiles({
            body:
              para(run("x".repeat(MAX_DOCX_CHARS - room))) +
              para(`<w:hyperlink r:id="map">${run("Map: ", ["b"])}${run(label)}</w:hyperlink>`),
            rels: [["map", type, url.href, true]],
            deflate,
          }),
        ),
      );
    for (const end of [
      url.href.indexOf("ranger") + 2,
      url.href.indexOf("ridge") + 2,
      url.href.indexOf("@"),
    ]) {
      const doc = await read(url.href, "Map: ".length + end);
      expect(doc.cut).toBe(true);
      expect(textOf(doc.blocks.slice(-1))).toBe("Map: https://…");
    }
    const upper = await read(url.href.replace("https:", "HTTPS:"), "Map: HTTPS://ra".length);
    expect(textOf(upper.blocks.slice(-1))).toBe("Map: HTTPS://…");
    const other = await read("https://river.example", "Map: https://riv".length);
    expect(textOf(other.blocks.slice(-1))).toBe("Map: https://riv");
    const whole = await read("https://ra", "Map: https://ra".length);
    expect(whole.cut).toBe(false);
    expect(textOf(whole.blocks.slice(-1))).toBe("Map: https://ra");
  });

  it("F-650: past its table cells, its pictures, its text or its nesting, it is cut", async () => {
    // Empty cells, so only the cells count: past them the table is cut.
    const columns = 100;
    const row = `<w:tr>${"<w:tc/>".repeat(columns)}</w:tr>`;
    const cells = await readDocx(
      zip(
        docxFiles({
          body: `<w:tbl>${row.repeat(MAX_DOCX_CELLS / columns + 1)}</w:tbl>`,
          deflate,
        }),
      ),
    );
    expect(cells.cut).toBe(true);
    const drawnCells =
      cells.blocks[0]?.kind === "table" ? cells.blocks[0].rows.flatMap((row) => row.cells) : [];
    expect(drawnCells).toHaveLength(MAX_DOCX_CELLS);

    const many = await readDocx(
      zip(
        docxFiles({
          body: para(
            Array.from({ length: MAX_DOCX_PICTURES + 1 }, () => picture("rPic1", "p", 4, 4)).join(
              "",
            ),
          ),
          media: { "image1.png": PNG },
          deflate,
        }),
      ),
    );
    expect(many.cut).toBe(true);
    expect(many.pictures).toHaveLength(MAX_DOCX_PICTURES);

    const long = await readDocx(
      zip(docxFiles({ body: para(run("x".repeat(MAX_DOCX_CHARS + 10))), deflate })),
    );
    expect(long.cut).toBe(true);
    expect(textOf(long.blocks)).toHaveLength(MAX_DOCX_CHARS);

    let nested = para(run("inside"));
    for (let n = 0; n <= MAX_DOCX_NESTING; n += 1)
      nested = `<w:tbl><w:tr><w:tc>${nested}</w:tc></w:tr></w:tbl>`;
    const deep = await readDocx(zip(docxFiles({ body: nested, deflate })));
    expect(deep.cut).toBe(true);
    expect(textOf(deep.blocks)).not.toContain("inside");
  });

  /** `xml` in `depth` wrappers: `inner` the innermost, then content controls and custom XML in turn. */
  const wrapped = (xml: string, depth: number, inner: "sdt" | "customXml" = "sdt") => {
    let out = xml;
    for (let n = 0; n < depth; n += 1) {
      const control = (n % 2 === 0) === (inner === "sdt");
      out = control
        ? `<w:sdt><w:sdtContent>${out}</w:sdtContent></w:sdt>`
        : `<w:customXml>${out}</w:customXml>`;
    }
    return out;
  };
  const cell = (text: string) => `<w:tc>${para(run(text))}</w:tc>`;
  const row = (...texts: string[]) => `<w:tr>${texts.map(cell).join("")}</w:tr>`;
  /** A rota: a line, a table with `middle` as its third row, a line. */
  const rota = (middle: string) =>
    readDocx(
      zip(
        docxFiles({
          body:
            para(run("The spring crews, by trail.")) +
            `<w:tbl>${row("Trail", "Crew", "Day")}${row("Ridge loop", "North", "Monday")}${middle}${row("Fern gully", "East", "Wednesday")}</w:tbl>` +
            para(run("Tools are in the shed.")),
          deflate,
        }),
      ),
    );
  /** The document's text outside its table, and each of its table's rows as its cells' text. */
  const drawn = (doc: DocxDocument) => ({
    lines: doc.blocks.filter((block) => block.kind === "paragraph").map((block) => textOf([block])),
    rows: doc.blocks.flatMap((block) =>
      block.kind === "table"
        ? block.rows.map((each) => each.cells.map((one) => textOf(one.blocks)))
        : [],
    ),
  });

  it("F-650: a table's rows and cells wrapped as deep as the nesting allows show whole, with no cut", async () => {
    for (const middle of [
      wrapped(row("Old mill", "South", "Tuesday"), MAX_DOCX_NESTING),
      wrapped(row("Old mill", "South", "Tuesday"), MAX_DOCX_NESTING, "customXml"),
      `<w:tr>${cell("Old mill")}${wrapped(cell("South"), MAX_DOCX_NESTING)}${cell("Tuesday")}</w:tr>`,
    ]) {
      const doc = await rota(middle);
      expect(drawn(doc)).toEqual({
        lines: ["The spring crews, by trail.", "Tools are in the shed."],
        rows: [
          ["Trail", "Crew", "Day"],
          ["Ridge loop", "North", "Monday"],
          ["Old mill", "South", "Tuesday"],
          ["Fern gully", "East", "Wednesday"],
        ],
      });
      expect(doc.cut).toBe(false);
    }
  });

  it("F-650: a table's row wrapped past the nesting is cut, and says so; the rows before it show whole", async () => {
    for (const inner of ["sdt", "customXml"] as const) {
      const doc = await rota(
        wrapped(row("Old mill", "South", "Tuesday"), MAX_DOCX_NESTING + 1, inner),
      );
      expect(doc.cut, inner).toBe(true);
      // The document's first part, up to the row it doesn't open: nothing from there on.
      expect(drawn(doc), inner).toEqual({
        lines: ["The spring crews, by trail."],
        rows: [
          ["Trail", "Crew", "Day"],
          ["Ridge loop", "North", "Monday"],
        ],
      });
    }
  });

  it("F-650: a row's cell wrapped past the nesting is cut, and says so; the cells and rows before it show whole", async () => {
    for (const inner of ["sdt", "customXml"] as const) {
      const doc = await rota(
        `<w:tr>${cell("Old mill")}${wrapped(cell("South"), MAX_DOCX_NESTING + 1, inner)}${cell("Tuesday")}</w:tr>`,
      );
      expect(doc.cut, inner).toBe(true);
      expect(drawn(doc), inner).toEqual({
        lines: ["The spring crews, by trail."],
        rows: [["Trail", "Crew", "Day"], ["Ridge loop", "North", "Monday"], ["Old mill"]],
      });
    }
  });

  it("F-650: past the nesting, a wrapper with no row, cell or wrapper of its own draws nothing and cuts nothing", async () => {
    for (const empty of [
      "<w:sdt><w:sdtContent/></w:sdt>",
      "<w:sdt><w:sdtContent>\n          \n        </w:sdtContent></w:sdt>",
      '<w:sdt><w:sdtPr><w:alias w:val="Crew"/></w:sdtPr></w:sdt>',
      '<w:sdt><w:sdtContent><w:bookmarkStart w:id="0" w:name="rota"/><w:bookmarkEnd w:id="0"/></w:sdtContent></w:sdt>',
      '<w:customXml w:element="crew"/>',
      '<w:customXml w:element="crew">\n  <w:customXmlPr><w:attr w:name="id" w:val="7"/></w:customXmlPr>\n</w:customXml>',
    ]) {
      // Between rows: the rows after it and the line after the table still show.
      const between = await rota(
        wrapped(empty, MAX_DOCX_NESTING) + row("Old mill", "South", "Tuesday"),
      );
      expect(between.cut, empty).toBe(false);
      expect(drawn(between), empty).toEqual({
        lines: ["The spring crews, by trail.", "Tools are in the shed."],
        rows: [
          ["Trail", "Crew", "Day"],
          ["Ridge loop", "North", "Monday"],
          ["Old mill", "South", "Tuesday"],
          ["Fern gully", "East", "Wednesday"],
        ],
      });
      // Between cells: the cell after it too.
      const inRow = await rota(
        `<w:tr>${cell("Old mill")}${wrapped(empty, MAX_DOCX_NESTING)}${cell("Tuesday")}</w:tr>`,
      );
      expect(inRow.cut, empty).toBe(false);
      expect(drawn(inRow).rows, empty).toEqual([
        ["Trail", "Crew", "Day"],
        ["Ridge loop", "North", "Monday"],
        ["Old mill", "Tuesday"],
        ["Fern gully", "East", "Wednesday"],
      ]);
    }
  });

  it("F-650: past the nesting, a wrapper that holds another wrapper is cut unopened, however empty that one is", async () => {
    for (const inside of ["<w:customXml/>", "<w:sdt><w:sdtContent/></w:sdt>"]) {
      const doc = await rota(
        wrapped(`<w:sdt><w:sdtContent>${inside}</w:sdtContent></w:sdt>`, MAX_DOCX_NESTING),
      );
      expect(doc.cut, inside).toBe(true);
      expect(drawn(doc), inside).toEqual({
        lines: ["The spring crews, by trail."],
        rows: [
          ["Trail", "Crew", "Day"],
          ["Ridge loop", "North", "Monday"],
        ],
      });
    }
  });

  it("F-650: a table cut inside a cell ends its row at that cell, which keeps what it drew", async () => {
    const spanned = (text: string, span: number) =>
      `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr>${para(run(text))}</w:tc>`;
    /** Crews: a table whose second row's first cell holds a line and a table, `middle` its second row. */
    const crews = (middle: string) =>
      readDocx(
        zip(
          docxFiles({
            body:
              para(run("The spring crews, by trail.")) +
              `<w:tbl><w:tr>${cell("Trail")}${spanned("Crew", 2)}</w:tr>` +
              `<w:tr><w:tc>${para(run("Ridge loop"))}<w:tbl>${row("Bridge", "Boards")}${middle}${row("Sign", "Post")}</w:tbl></w:tc>${spanned("North", 2)}</w:tr>` +
              `<w:tr>${cell("Fern gully")}${spanned("East", 2)}</w:tr></w:tbl>` +
              para(run("Tools are in the shed.")),
            deflate,
          }),
        ),
      );
    /** The lines outside the table; each of its rows' cells, with its span and its blocks. */
    const shape = (doc: DocxDocument) => ({
      lines: doc.blocks
        .filter((block) => block.kind === "paragraph")
        .map((block) => textOf([block])),
      rows: doc.blocks.flatMap((block) =>
        block.kind === "table"
          ? block.rows.map((each) =>
              each.cells.map((one) => ({
                span: one.span,
                blocks: one.blocks.map((inner) =>
                  inner.kind === "table"
                    ? inner.rows.map((sub) => sub.cells.map((c) => textOf(c.blocks)))
                    : textOf([inner]),
                ),
              })),
            )
          : [],
      ),
    });

    const cut = await crews(wrapped(row("Rail", "Screws"), MAX_DOCX_NESTING + 1));
    expect(cut.cut).toBe(true);
    // The cell that met the cut keeps its line and the inner table's first row; North isn't drawn.
    expect(shape(cut)).toEqual({
      lines: ["The spring crews, by trail."],
      rows: [
        [
          { span: 1, blocks: ["Trail"] },
          { span: 2, blocks: ["Crew"] },
        ],
        [{ span: 1, blocks: ["Ridge loop", [["Bridge", "Boards"]]] }],
      ],
    });

    const whole = await crews(wrapped(row("Rail", "Screws"), MAX_DOCX_NESTING));
    expect(whole.cut).toBe(false);
    expect(shape(whole)).toEqual({
      lines: ["The spring crews, by trail.", "Tools are in the shed."],
      rows: [
        [
          { span: 1, blocks: ["Trail"] },
          { span: 2, blocks: ["Crew"] },
        ],
        [
          {
            span: 1,
            blocks: [
              "Ridge loop",
              [
                ["Bridge", "Boards"],
                ["Rail", "Screws"],
                ["Sign", "Post"],
              ],
            ],
          },
          { span: 2, blocks: ["North"] },
        ],
        [
          { span: 1, blocks: ["Fern gully"] },
          { span: 2, blocks: ["East"] },
        ],
      ],
    });
  });
});

describe("a Word document in the reader", () => {
  const file = (name: string): ChatFile =>
    ({ name, mimeType: null, sizeBytes: null, artifactId: "a" }) as unknown as ChatFile;

  it("F-650: a .docx that is a zip opens as a document; one that isn't has no preview", () => {
    const bytes = reportDocx(PNG);
    expect(bodyOf("trail-report.docx", null, bytes)).toBe("docx");
    expect(
      bodyOf(
        "report",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes,
      ),
    ).toBe("docx");
    expect(bodyOf("with-macros.docm", null, bytes)).toBe("docx");
    expect(bodyOf("old-minutes.docx", null, new TextEncoder().encode("not a zip"))).toBe("none");
    expect(typeWords("trail-report.docx", null)).toBe("Word document");
  });

  it("F-650: a .docx that isn't a zip says it can't be shown, in the Word document's own words", () => {
    const notZip = new TextEncoder().encode("not a zip");
    const phase = contentPhase(file("old-minutes.docx"), null, notZip);
    expect(phase.status === "content" && phase.body).toBe("none");
    expect(phase.status === "content" && phase.why).toBe(DOCX_WORDS.unreadable);
    // Served as a Word document under another name, the same.
    const typed = contentPhase(
      file("old-minutes"),
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      notZip,
    );
    expect(typed.status === "content" && typed.why).toBe(DOCX_WORDS.unreadable);
    // Named as one but served as a picture its bytes aren't, the same.
    const picture = contentPhase(file("old-minutes.docx"), "image/png", notZip);
    expect(picture.status === "content" && picture.why).toBe(DOCX_WORDS.unreadable);
    // Any other file with no preview keeps the general sentence.
    const other = contentPhase(file("track.bin"), "application/x-msdownload", notZip);
    expect(other.status === "content" && other.why).toBeFalsy();
  });

  it("#1558: an unreadable Office file uses its served type before its name", () => {
    const notZip = new TextEncoder().encode("not a zip");
    const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const deck = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    expect(contentPhase(file("budget.docx"), sheet, notZip)).toMatchObject({
      body: "none",
      why: XLSX_WORDS.unreadable,
    });
    expect(contentPhase(file("minutes.xlsx"), word, notZip)).toMatchObject({
      body: "none",
      why: DOCX_WORDS.unreadable,
    });
    expect(contentPhase(file("slides.docx"), deck, notZip)).toMatchObject({
      body: "none",
      why: PPTX_WORDS.unreadable,
    });
  });

  it("F-650: a read answered after the reader moved on is dropped; one that can't be read says so", async () => {
    const phase = contentPhase(file("trail-report.docx"), null, reportDocx(PNG));
    if (phase.status !== "content") throw new Error("content");
    const doc = await readDocx(reportDocx(PNG));
    let current = true;
    const slow = (data: Uint8Array) =>
      readDocx(data).then((read) => {
        current = false;
        return read;
      });
    expect(await readDocxPhase(phase, slow, () => current)).toBeNull();
    const read = await readDocxPhase(phase, readDocx, () => true);
    expect(read?.docx).toEqual(doc);
    const broken = await readDocxPhase(
      { ...phase, data: new Uint8Array([0x50, 0x4b, 3, 4, 1, 2]) },
      readDocx,
      () => true,
    );
    expect(broken).toMatchObject({ body: "none", why: DOCX_WORDS.unreadable });
    expect(DOCX_WORDS.unreadable).toBe(
      "This Word document can't be shown here. Save gives the file as it is.",
    );
  });
});

describe("Word review notes", () => {
  const id = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
  const start = '<w:commentRangeStart w:id="2"/>';
  const end = '<w:commentRangeEnd w:id="2"/>';
  const ref = '<w:r><w:commentReference w:id="2"/></w:r>';
  const entry = (text: string) =>
    '<w:comment w:id="2" w:author="Reviewer">' + para(run(text)) + "</w:comment>";
  const part = (entries: string) =>
    '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    entries +
    "</w:comments>";
  const read = (body: string, xml: string, external = false) =>
    readDocx(
      zip(
        docxFiles({
          body,
          rels: [["rReview", id, "review.xml", external]],
          extra: [{ name: "word/review.xml", data: xml }],
        }),
      ),
    );
  const body = para(run("Before ") + start + run("the crossing") + end + ref + run(" after"));

  it("F-650: numbers comments by their real anchors and keeps the original paragraph boundaries", async () => {
    const doc = await readDocx(annotatedDocx());
    expect(doc.comments).toBe(2);
    expect(doc.left).toEqual([]);
    const all = inlinesOf(doc.blocks);
    expect(all.filter((each) => each.kind === "comment").map((each) => each.comment)).toEqual([
      {
        number: 1,
        author: "Site lead",
        text: "Keep the detour on the map until both inspections are complete.\nCheck the west bridge first.",
      },
      { number: 2, author: "Trail crew", text: "Add the elevation gain to the route card." },
    ]);
    expect(
      all.flatMap((each) => (each.kind === "text" && each.marks.highlight ? [each.text] : [])),
    ).toEqual([
      "Both footbridges are closed for repairs.",
      "Allow an extra 20 minutes for the climb.",
    ]);
  });

  it("F-650: a point comment has a marker alone and an explicit highlight keeps its exact text", async () => {
    const doc = await read(
      para(run("A") + run("B", ['highlight w:val="yellow"']) + run("C") + ref),
      part(entry("One")),
    );
    expect(inlinesOf(doc.blocks)).toEqual([
      { kind: "text", text: "A", marks: {} },
      { kind: "text", text: "B", marks: { highlight: true } },
      { kind: "text", text: "C", marks: {} },
      { kind: "comment", comment: { number: 1, author: "Reviewer", text: "One" } },
    ]);
  });

  it("F-650: missing, duplicate, oversized or external notes never hide or mark the body", async () => {
    const one = part(entry("Note"));
    for (const doc of [
      await read(body, "<!DOCTYPE note>"),
      await read(body, part("")),
      await read(body, part(entry("First") + entry("Second"))),
      await read(body, part(entry("x".repeat(MAX_DOCX_CHARS)))),
      await read(body, one, true),
      await read(body.replace(end, ""), one),
      await read(body.replace(ref, ref + ref), one),
    ]) {
      expect(doc.left).toContain("comments");
      expect(doc.comments).toBeUndefined();
      expect(doc.cut).toBe(false);
      expect(textOf(doc.blocks)).toContain("Before the crossing after");
      expect(
        inlinesOf(doc.blocks).some((each) => each.kind === "text" && each.marks.highlight),
      ).toBe(false);
    }
  });

  it("F-650: comment words remain plain text and a partial set is called out", async () => {
    const text = "<img src='https://example.com/never-loaded'>";
    const doc = await read(
      body + para('<w:r><w:commentReference w:id="3"/></w:r>'),
      part(entry(text)),
    );
    expect(doc.left).toEqual(["some-comments"]);
    expect(doc.comments).toBe(1);
    expect(inlinesOf(doc.blocks).find((each) => each.kind === "comment")?.comment?.text).toBe(text);
  });
});

const clause = (text: string, num: number) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const words = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const clauseNumbering = (second: string) =>
  `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/>${second}</w:num></w:numbering>`;

async function numbers(second: string) {
  const body =
    clause("Rent", 1) + clause("Deposit", 1) + words("Both parties agree.") + clause("Repairs", 2);
  const doc = await readDocx(zip(docxFiles({ body, numbering: clauseNumbering(second) })));
  return doc.blocks.flatMap((block: Block) =>
    block.kind === "list" ? block.items.map((each) => each.label) : [],
  );
}

async function accepted(second: string) {
  const body = clause("Rent", 1) + second + clause("Repairs", 1);
  const doc = await readDocx(zip(docxFiles({ body, numbering: clauseNumbering("") })));
  return doc.blocks.flatMap((block: Block) =>
    block.kind === "list" ? block.items.map((each) => each.label) : [],
  );
}

// Word keeps one count for every list made from the same definition (w:abstractNum), unless a list
// says where it starts.
describe("numbered clauses in a Word document", () => {
  it("#9418: a list that says it starts at 1 starts there", async () => {
    const restart = '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>';
    expect(await numbers(restart)).toEqual(["1.", "2.", "1."]);
  });

  it("#9418: a list of the same definition goes on from the one before it, as in Word", async () => {
    expect(await numbers("")).toEqual(["1.", "2.", "3."]);
  });

  it("#9418: an untouched list counts each of its items", async () => {
    expect(await accepted(clause("Deposit", 1))).toEqual(["1.", "2.", "3."]);
  });

  it("#9418: a clause deleted with tracked changes takes no number, as changes are shown accepted", async () => {
    const deleted = `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:rPr><w:del w:id="1" w:author="Ada" w:date="2026-12-01T10:00:00Z"/></w:rPr></w:pPr><w:del w:id="2" w:author="Ada" w:date="2026-12-01T10:00:00Z"><w:r><w:delText>Deposit</w:delText></w:r></w:del></w:p>`;
    expect(await accepted(deleted)).toEqual(["1.", "2."]);
  });

  it("#9418: a page break kept inside a deleted paragraph still starts its page", async () => {
    const kept = `<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="Ada" w:date="2026-12-01T10:00:00Z"/></w:rPr></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>`;
    const doc = await readDocx(zip(docxFiles({ body: words("Rent") + kept + words("Repairs") })));
    expect(doc.blocks.filter((each) => each.kind === "page")).toHaveLength(1);
  });
});
