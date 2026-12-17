// A Word document previews as its pages: what is read of how the file sets its paragraphs, runs
// and pages, each as a bounded number or a named choice, and how the body is drawn as one white
// sheet for each page the file breaks to. The documents are made up (docx-fixtures.ts).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { familyOf, readDocx, type Block, type DocxDocument } from "../src/work/docx/docx.ts";
import { DocxView, sheetsOf } from "../src/work/docx/DocxView.tsx";
import {
  docxFiles,
  essayDocx,
  layoutReportDocx,
  para,
  run,
  sectPr,
  stylesWith,
  zip,
} from "./docx-fixtures.ts";

/** A document of `body`, with `defaults` and `styles` in its styles part when given. */
const read = (
  body: string,
  options: { defaults?: string; styles?: string; section?: string } = {},
) =>
  readDocx(
    zip(
      docxFiles({
        body,
        ...(options.defaults !== undefined || options.styles !== undefined
          ? { styles: stylesWith(options.defaults ?? "", options.styles ?? "") }
          : {}),
        ...(options.section ? { section: options.section } : {}),
      }),
    ),
  );

/** Each block's look, in order. */
const looks = (doc: DocxDocument) =>
  doc.blocks.map((block) => ("look" in block ? block.look : undefined));

describe("how a Word document sets its paragraphs", () => {
  it("reads each paragraph's alignment: centred, justified, right, and left as the start", async () => {
    const doc = await read(
      [
        para(run("A title"), undefined, '<w:jc w:val="center"/>'),
        para(run("Set full"), undefined, '<w:jc w:val="both"/>'),
        para(run("At the right"), undefined, '<w:jc w:val="right"/>'),
        para(run("At the left"), undefined, '<w:jc w:val="left"/>'),
        para(run("Not a value"), undefined, '<w:jc w:val="&lt;b&gt;"/>'),
        para(run("Not one either"), undefined, '<w:jc w:val="constructor"/>'),
      ].join(""),
    );
    expect(looks(doc)).toEqual([
      { align: "center" },
      { align: "justify" },
      { align: "end" },
      { align: "start" },
      undefined,
      undefined,
    ]);
  });

  it("reads line spacing as a multiple of a line, exact points or at least points", async () => {
    const doc = await read(
      [
        para(run("Double"), undefined, '<w:spacing w:line="480" w:lineRule="auto"/>'),
        para(run("One and a half"), undefined, '<w:spacing w:line="360"/>'),
        para(run("Exactly 14"), undefined, '<w:spacing w:line="280" w:lineRule="exact"/>'),
        para(run("At least 18"), undefined, '<w:spacing w:line="360" w:lineRule="atLeast"/>'),
        para(run("Out of bounds"), undefined, '<w:spacing w:line="-240"/>'),
      ].join(""),
    );
    expect(looks(doc).map((look) => look?.line)).toEqual([
      { rule: "multiple", value: 2 },
      { rule: "multiple", value: 1.5 },
      { rule: "exact", value: 14 },
      { rule: "atLeast", value: 18 },
      undefined,
    ]);
  });

  it("reads first-line and hanging indents and the start and end indents, in points", async () => {
    const doc = await read(
      [
        para(run("First line"), undefined, '<w:ind w:firstLine="720"/>'),
        para(run("Hanging"), undefined, '<w:ind w:left="720" w:hanging="720"/>'),
        para(run("Both sides"), undefined, '<w:ind w:start="1440" w:end="360"/>'),
        // Word lets a hanging indent win over a first line's.
        para(run("Hanging wins"), undefined, '<w:ind w:firstLine="720" w:hanging="360"/>'),
      ].join(""),
    );
    expect(looks(doc)).toEqual([
      { first: 36 },
      { start: 36, first: -36 },
      { start: 72, end: 18 },
      { first: -18 },
    ]);
  });

  it("reads space before and after a paragraph, in points", async () => {
    const doc = await read(
      [
        para(run("Spaced"), undefined, '<w:spacing w:before="240" w:after="120"/>'),
        para(run("Too far"), undefined, '<w:spacing w:before="99999999" w:after="1e3"/>'),
      ].join(""),
    );
    expect(looks(doc)).toEqual([{ before: 12, after: 6 }, undefined]);
  });

  it("reads type sizes: a paragraph's from the defaults and its style, a run's own and its character style's", async () => {
    const doc = await read(
      [
        para(run("Body")),
        para(run("Heading"), "Big"),
        para(
          '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>Small</w:t></w:r>' +
            '<w:r><w:rPr><w:rStyle w:val="Note"/></w:rPr><w:t>Note</w:t></w:r>' +
            '<w:r><w:rPr><w:sz w:val="99999"/></w:rPr><w:t>Too big</w:t></w:r>',
        ),
      ].join(""),
      {
        defaults: '<w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault>',
        styles:
          '<w:style w:type="paragraph" w:styleId="Big"><w:name w:val="Big"/><w:rPr><w:sz w:val="36"/></w:rPr></w:style>' +
          '<w:style w:type="character" w:styleId="Note"><w:name w:val="Note"/><w:rPr><w:sz w:val="16"/></w:rPr></w:style>',
      },
    );
    expect(looks(doc).map((look) => look?.size)).toEqual([12, 18, 12]);
    const third = doc.blocks[2];
    expect(third?.kind === "paragraph" && third.content).toEqual([
      { kind: "text", text: "Small", marks: { size: 9 } },
      { kind: "text", text: "Note", marks: { size: 8 } },
      { kind: "text", text: "Too big", marks: {} },
    ]);
  });

  it("sets a paragraph as its file does: the defaults, then its style and the style it is based on, then its own", async () => {
    const doc = await read(
      [
        para(run("Plain")),
        para(run("Quoted"), "Quote"),
        para(run("Own"), "Quote", '<w:jc w:val="end"/>'),
      ].join(""),
      {
        defaults:
          '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259"/></w:pPr></w:pPrDefault>',
        styles:
          '<w:style w:type="paragraph" w:default="1" w:styleId="Body"><w:name w:val="Body"/><w:pPr><w:spacing w:after="120"/><w:ind w:firstLine="360"/></w:pPr></w:style>' +
          '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Body"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr></w:style>',
      },
    );
    const line = { rule: "multiple", value: 259 / 240 };
    expect(looks(doc)).toEqual([
      // No style named: the document's default style.
      { after: 6, line, first: 18 },
      { after: 0, line, first: 18, align: "center" },
      { after: 0, line, first: 18, align: "end" },
    ]);
  });
});

describe("how a Word document sets its pages", () => {
  it("reads each section's page size and margins, in points", async () => {
    const doc = await read(
      para(run("On A4"), undefined, sectPr(11906, 16838, [1134, 1418, 1134, 1418])) +
        para(run("On a landscape Letter page")),
      { section: sectPr(15840, 12240, 720) },
    );
    expect(doc.sections).toEqual([
      { width: 595.3, height: 841.9, top: 56.7, right: 70.9, bottom: 56.7, left: 70.9 },
      { width: 792, height: 612, top: 36, right: 36, bottom: 36, left: 36 },
    ]);
  });

  it("takes a Letter page with inch margins where a section gives no page, or one out of bounds", async () => {
    const letter = { width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72 };
    expect((await read(para(run("No page")))).sections).toEqual([letter]);
    const tiny = await read(para(run("Tiny")), {
      section: '<w:sectPr><w:pgSz w:w="10" w:h="99999999"/></w:sectPr>',
    });
    expect(tiny.sections).toEqual([letter]);
    // Margins that leave less than an inch are not drawn as given.
    const wide = await read(para(run("Wide margins")), { section: sectPr(12240, 15840, 8000) });
    expect(wide.sections).toEqual([letter]);
  });

  it("starts a page only at a page break, a paragraph set to start one, or a section that starts one", async () => {
    const doc = await read(
      [
        para(run("One")),
        para(run("Still one")),
        '<w:p><w:r><w:t>Before the break</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t>After it</w:t></w:r></w:p>',
        para(run("Starts a page"), undefined, "<w:pageBreakBefore/>"),
        para(run("End of the first section"), undefined, sectPr(12240, 15840, 1440)),
        // How a section starts is in its own settings, at its end.
        para(run("Second section"), undefined, sectPr(12240, 15840, 1440, "nextPage")),
        para(run("Runs on in the third section")),
        '<w:p><w:r><w:t>Its own break</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t>On a page of the third</w:t></w:r></w:p>',
      ].join(""),
      { section: sectPr(15840, 12240, 1440, "continuous") },
    );
    expect(
      doc.blocks.map((block) =>
        block.kind === "page"
          ? `page ${block.section}`
          : (block as { content: Array<{ text?: string }> }).content[0]!.text,
      ),
    ).toEqual([
      "One",
      "Still one",
      "Before the break",
      "page 0",
      "After it",
      "page 0",
      "Starts a page",
      "End of the first section",
      "page 1",
      "Second section",
      // The third section runs on: no new page, though its page is another.
      "Runs on in the third section",
      // A break in it starts a page of its own section's.
      "Its own break",
      "page 2",
      "On a page of the third",
    ]);
  });

  it("starts no blank page where a paragraph set to start one comes right after a break", async () => {
    const doc = await read(
      [
        para(run("One"), undefined, sectPr(12240, 15840, 1440)),
        para(run("Chapter two"), undefined, "<w:pageBreakBefore/>"),
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
        para(run("Chapter three"), undefined, "<w:pageBreakBefore/>"),
      ].join(""),
    );
    expect(doc.blocks.map((block) => block.kind)).toEqual([
      "paragraph",
      "page",
      "paragraph",
      "page",
      "paragraph",
    ]);
  });
});

describe("the families a Word document's fonts are drawn in", () => {
  it("maps a font's name to a local serif, sans or mono family, serif when it isn't known", () => {
    const families = Object.fromEntries(
      [
        "Times New Roman",
        "Garamond",
        "Palatino Linotype",
        "Noto Serif",
        "Roboto Slab",
        "Calibri",
        "Aptos",
        "Arial",
        "Helvetica Neue",
        "Microsoft Sans Serif",
        "Century Gothic",
        "Courier New",
        "Consolas",
        "JetBrains Mono",
        "Made Up Display",
        "",
      ].map((name) => [name, familyOf(name)]),
    );
    expect(families).toEqual({
      "Times New Roman": "serif",
      Garamond: "serif",
      "Palatino Linotype": "serif",
      "Noto Serif": "serif",
      "Roboto Slab": "serif",
      Calibri: "sans",
      Aptos: "sans",
      Arial: "sans",
      "Helvetica Neue": "sans",
      "Microsoft Sans Serif": "sans",
      "Century Gothic": "sans",
      "Courier New": "mono",
      Consolas: "mono",
      "JetBrains Mono": "mono",
      "Made Up Display": "serif",
      "": "serif",
    });
  });

  it("reads a family from a run's fonts or its theme's, and keeps only the family, never the name", async () => {
    const doc = await readDocx(layoutReportDocx());
    const [title, intro] = doc.blocks;
    // The theme's heading font is Calibri Light, its body font Calibri: both sans.
    expect(title).toMatchObject({ kind: "heading", look: { family: "sans", size: 28 } });
    expect(intro).toMatchObject({ kind: "paragraph", look: { family: "sans", size: 11 } });
    const filed = doc.blocks.find(
      (block) =>
        block.kind === "paragraph" &&
        block.content.some((each) => each.kind === "text" && each.text === "AC-2026-07"),
    );
    expect(filed?.kind === "paragraph" && filed.content[1]).toEqual({
      kind: "text",
      text: "AC-2026-07",
      marks: { size: 10, family: "mono" },
    });
    expect(JSON.stringify(doc)).not.toMatch(/Calibri|Consolas|Times/);
  });
});

describe("a Word document drawn as its pages", () => {
  const LETTER = { width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72 };
  const LANDSCAPE = { ...LETTER, width: 792, height: 612 };
  const text = (words: string): Block => ({
    kind: "paragraph",
    content: [{ kind: "text", text: words, marks: {} }],
  });

  it("puts each page the file breaks to on a sheet of its own, in its section's page", () => {
    const sheets = sheetsOf({
      sections: [LETTER, LANDSCAPE],
      blocks: [
        text("one"),
        { kind: "page", section: 0 },
        text("two"),
        { kind: "page", section: 1 },
        text("three"),
      ],
    });
    expect(sheets).toEqual([
      { layout: LETTER, blocks: [text("one")] },
      { layout: LETTER, blocks: [text("two")] },
      { layout: LANDSCAPE, blocks: [text("three")] },
    ]);
  });

  it("names each sheet as a page of the whole, sizes it by its page, and sets its paragraphs in points at its scale", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(essayDocx()) }),
    );
    const sheets = [
      ...html.matchAll(
        /<div class="docx-sheet" role="group" aria-label="([^"]+)" style="([^"]+)"/g,
      ),
    ];
    expect(sheets.map((each) => each[1])).toEqual(["Page 1 of 2", "Page 2 of 2"]);
    expect(sheets[0]![2]).toBe(
      "--docx-page-width:612;--docx-page-height:792;padding:calc(72 * var(--docx-pt)) calc(72 * var(--docx-pt)) calc(72 * var(--docx-pt)) calc(72 * var(--docx-pt))",
    );
    // The centred title, double spaced (a single line is 1.15 of the size).
    expect(html).toContain(
      '<h1 class="docx-title docx-serif" style="text-align:center;font-size:calc(12 * var(--docx-pt));line-height:2.3">Shade and Spores',
    );
    // A body paragraph's first line, and a reference's hanging indent.
    expect(html).toContain(
      'style="font-size:calc(12 * var(--docx-pt));line-height:2.3;text-indent:calc(36 * var(--docx-pt))">On the north slope',
    );
    expect(html).toContain(
      'style="font-size:calc(12 * var(--docx-pt));line-height:2.3;margin-inline-start:calc(36 * var(--docx-pt));text-indent:calc(-36 * var(--docx-pt))">Brennan, L.',
    );
    // Nothing of the file's fonts is drawn: only the family chosen for them.
    expect(html).not.toContain("Times New Roman");
  });

  it("draws exact and least line heights, space before and after, and a run's own size and family", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(layoutReportDocx()) }),
    );
    expect(html).toContain(
      "line-height:calc(12 * var(--docx-pt));padding-block-end:calc(8 * var(--docx-pt))",
    );
    expect(html).toContain("line-height:max(1.15em, calc(18 * var(--docx-pt)))");
    expect(html).toContain(
      'style="font-size:calc(16 * var(--docx-pt));line-height:1.241;padding-block-start:calc(18 * var(--docx-pt));padding-block-end:calc(4 * var(--docx-pt))">Sites',
    );
    expect(html).toContain(
      '<span class="docx-mono" style="font-size:calc(10 * var(--docx-pt))">AC-2026-07</span>',
    );
    const sizes = [
      ...html.matchAll(
        /aria-label="(Page \d of \d)" style="--docx-page-width:([\d.]+);--docx-page-height:([\d.]+)/g,
      ),
    ];
    expect(sizes.map((each) => each.slice(1))).toEqual([
      ["Page 1 of 2", "595.3", "841.9"],
      ["Page 2 of 2", "841.9", "595.3"],
    ]);
  });

  it("scales every sheet by one scale, the pane's width over the file's widest page, so type is the same size on each", async () => {
    const survey = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(layoutReportDocx()) }),
    );
    // A4 portrait, then landscape: both at the landscape page's scale.
    expect(survey).toContain('<div class="docx-pages" style="--docx-widest:841.9">');
    const essay = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(essayDocx()) }),
    );
    expect(essay).toContain('<div class="docx-pages" style="--docx-widest:612">');
    // Every sheet's point is worked out from that one width, never its own page's.
    const css = readFileSync(new URL("../src/work/docx/docx.css", import.meta.url), "utf8");
    expect(css).toMatch(/--docx-pt: min\(100cqw \/ var\(--docx-widest\), 4px \/ 3\);/);
    expect(css).not.toMatch(/--docx-pt:[^;]*--docx-page-width/);
  });
});
