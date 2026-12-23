// A Word document previews as its pages: what is read of how the file sets its paragraphs, runs
// and pages, each as a bounded number or a named choice, and how the body is drawn as one white
// sheet for each page the file breaks to. The documents are made up (docx-fixtures.ts).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { familyOf, readDocx, type Block, type DocxDocument } from "../src/work/docx/docx.ts";
import { DocxView, sheetFrames, sheetsOf } from "../src/work/docx/DocxView.tsx";
import { DOCX_WORDS } from "../src/work/docx/words.ts";
import {
  bookletDocx,
  docxFiles,
  essayDocx,
  field,
  framesFor,
  item,
  layoutReportDocx,
  letterDocx,
  longEssayDocx,
  noticeDocx,
  para,
  run,
  sectPr,
  simpleField,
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
      { layout: LETTER, blocks: [text("one")], section: 0, first: true },
      { layout: LETTER, blocks: [text("two")], section: 0, first: false },
      { layout: LANDSCAPE, blocks: [text("three")], section: 1, first: true },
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

/** Each block as a line: a page and the section it starts, or a block's first words and its split. */
const outline = (doc: DocxDocument) =>
  doc.blocks.map((block) => {
    if (block.kind === "page") return `page ${block.section}`;
    if (block.kind !== "paragraph" && block.kind !== "heading") return block.kind;
    const first = block.content[0];
    const words = first?.kind === "text" ? first.text.split(" ").slice(0, 3).join(" ") : "(blank)";
    return [words, block.continues && "continues", block.continued && "continued"]
      .filter(Boolean)
      .join(" · ");
  });

/** A run that starts where Word last broke a page. */
const marked = (text: string) =>
  `<w:r><w:lastRenderedPageBreak/><w:t xml:space="preserve">${text}</w:t></w:r>`;

describe("where Word last broke a document's pages", () => {
  it("starts a sheet at each mark: inside a paragraph it splits it in two parts, at a paragraph's start it splits nothing", async () => {
    const doc = await readDocx(longEssayDocx(true));
    expect(outline(doc).slice(5)).toEqual([
      "Ferns are old",
      "We laid out · continues",
      "page 0",
      "before the sun · continued",
      "The first result",
      "Part of that",
      "page 0",
      "That something, the",
      "The second result",
      "The third result · continues",
      "page 0",
      "the upper plots · continued",
      "Taken together, the",
    ]);
    expect(sheetsOf(doc)).toHaveLength(4);
  });

  it("leaves a file with no marks one sheet: nothing is measured", async () => {
    const doc = await readDocx(longEssayDocx(false));
    expect(doc.blocks.some((block) => block.kind === "page")).toBe(false);
    expect(sheetsOf(doc)).toHaveLength(1);
  });

  it("starts no blank sheet where a mark comes right after a break, a section's end or a paragraph set to start a page", async () => {
    const doc = await read(
      [
        para(run("One")),
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
        `<w:p>${marked("Two")}</w:p>`,
        para(run("End of a section"), undefined, sectPr(12240, 15840, 1440)),
        `<w:p>${marked("Three")}</w:p>`,
        `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${marked("Four")}</w:p>`,
      ].join(""),
    );
    expect(outline(doc)).toEqual([
      "One",
      "page 0",
      "Two",
      "End of a",
      "page 1",
      "Three",
      "page 1",
      "Four",
    ]);
  });

  it("starts no page at a mark in a table's cell or a note", async () => {
    const doc = await readDocx(
      zip(
        docxFiles({
          body:
            para(run("Before")) +
            `<w:tbl><w:tr><w:tc><w:p>${run("Top of the cell ")}${marked("rest of the cell")}</w:p></w:tc></w:tr></w:tbl>` +
            para(run("After") + '<w:r><w:footnoteReference w:id="1"/></w:r>'),
          footnotes: `<w:footnote w:id="1"><w:p>${run("A note ")}${marked("that runs on")}</w:p></w:footnote>`,
        }),
      ),
    );
    expect(outline(doc)).toEqual(["Before", "table", "After"]);
    expect(doc.notes[0]!.blocks).toHaveLength(1);
  });

  it("draws a split paragraph's ends where they are: the space before and first indent on its first part, the space after on its last, a justified last line where it runs on", async () => {
    const doc = await read(
      `<w:p><w:pPr><w:jc w:val="both"/><w:spacing w:before="240" w:after="120"/><w:ind w:firstLine="720"/></w:pPr>${run("Starts on one page and ")}${marked("ends on the next.")}</w:p>`,
    );
    const html = renderToStaticMarkup(createElement(DocxView, { doc }));
    expect(html).toContain(
      '<p class="docx-p" style="text-align:justify;padding-block-start:calc(12 * var(--docx-pt));text-align-last:justify;text-indent:calc(36 * var(--docx-pt))" data-continues="">Starts on one page and </p>',
    );
    expect(html).toContain(
      '<p class="docx-p" style="text-align:justify;padding-block-end:calc(6 * var(--docx-pt))" data-continued="">ends on the next.</p>',
    );
  });
});

describe("an empty paragraph, contextual spacing and the space between paragraphs", () => {
  it("draws an empty paragraph as one blank line at the size its paragraph mark gives, and a paragraph of a page break as none", async () => {
    const doc = await read(
      [
        para(run("Above")),
        '<w:p><w:pPr><w:spacing w:after="240"/><w:rPr><w:sz w:val="32"/></w:rPr></w:pPr></w:p>',
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
        para(run("Below")),
      ].join(""),
    );
    expect(doc.blocks[1]).toEqual({
      kind: "paragraph",
      content: [],
      look: { after: 12, size: 16 },
    });
    expect(outline(doc)).toEqual(["Above", "(blank)", "page 0", "Below"]);
    const html = renderToStaticMarkup(createElement(DocxView, { doc }));
    expect(html).toContain(
      '<p class="docx-p" aria-hidden="true" style="font-size:calc(16 * var(--docx-pt));padding-block-end:calc(12 * var(--docx-pt))"><br/></p>',
    );
  });

  it("adds the space after one paragraph to the space before the next, as padding that never collapses", async () => {
    const doc = await read(
      para(run("First"), undefined, '<w:spacing w:after="240"/>') +
        para(run("Second"), undefined, '<w:spacing w:before="360"/>'),
    );
    const html = renderToStaticMarkup(createElement(DocxView, { doc }));
    expect(html).toContain('style="padding-block-end:calc(12 * var(--docx-pt))">First</p>');
    expect(html).toContain('style="padding-block-start:calc(18 * var(--docx-pt))">Second</p>');
    // No margin of the rendered Markdown's between them: padding adds, margins would collapse.
    const css = readFileSync(new URL("../src/work/docx/docx.css", import.meta.url), "utf8");
    expect(css).toMatch(
      /\.docx \.docx-sheet :is\(p, h1, h2, h3, h4, h5, h6, ul, ol, table, \.table-wrap\) \{\s*margin: 0;/,
    );
  });

  it("drops the space between two paragraphs of the same style where contextual spacing is set, on its own side only", async () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="Item"><w:name w:val="Item"/><w:pPr><w:contextualSpacing/><w:spacing w:before="120" w:after="120"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Body"><w:name w:val="Body"/><w:pPr><w:spacing w:before="120" w:after="120"/></w:pPr></w:style>';
    const doc = await read(
      [
        para(run("Body before"), "Body"),
        para(run("First item"), "Item"),
        para(run("Second item"), "Item"),
        para(run("Third, set apart"), "Item", '<w:contextualSpacing w:val="0"/>'),
        para(run("Body after"), "Body"),
        para(run("Body again"), "Body"),
      ].join(""),
      { styles },
    );
    expect(looks(doc)).toEqual([
      { before: 6, after: 6 },
      // Beside a paragraph of another style, its space stays.
      { before: 6 },
      {},
      // Set apart: its own space stays; the item before it still drops its side.
      { before: 6, after: 6 },
      { before: 6, after: 6 },
      // Same style, but neither sets contextual spacing: both spaces stay, and add.
      { before: 6, after: 6 },
    ]);
  });
});

describe("headers and footers drawn on each sheet", () => {
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  /** A document whose sections use a header and a footer of `header` and `footer`. */
  const withParts = (header: string, footer: string) =>
    readDocx(
      zip(
        docxFiles({
          body: para(run("The report")),
          section:
            '<w:sectPr><w:headerReference w:type="default" r:id="rHead"/><w:footerReference w:type="default" r:id="rFoot"/></w:sectPr>',
          rels: [
            ["rHead", `${REL}/header`, "header1.xml"],
            ["rFoot", `${REL}/footer`, "footer1.xml"],
          ],
          extra: [
            { name: "word/header1.xml", data: `<w:hdr ${W}>${header}</w:hdr>` },
            { name: "word/footer1.xml", data: `<w:ftr ${W}>${footer}</w:ftr>` },
          ],
        }),
      ),
    );
  /** The words of each sheet's header and footer, as drawn. */
  const framesDrawn = (html: string) =>
    [...html.matchAll(/<div class="docx-(header|footer)"[^>]*>(.*?)<\/div>/g)].map(
      ([, kind, inner]) => `${kind}: ${inner!.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'")}`,
    );

  it("#3333: reads a header with words and a footer with a page number, and no longer names them", async () => {
    const doc = await withParts(
      para(run("Alder Creek water survey")),
      para(field("PAGE  \\* MERGEFORMAT", "7", ["b"])),
    );
    expect(doc.left).toEqual([]);
    expect(DOCX_WORDS.left(doc.left)).toBeNull();
    expect(doc.parts).toEqual([
      [
        {
          kind: "paragraph",
          content: [{ kind: "text", text: "Alder Creek water survey", marks: {} }],
        },
      ],
      [
        {
          kind: "paragraph",
          content: [{ kind: "page-field", field: "page", text: "7", marks: { bold: true } }],
        },
      ],
    ]);
    expect(doc.frames).toEqual([
      { header: 36, footer: 36, headers: { default: 0 }, footers: { default: 1 } },
    ]);
  });

  it("#3333: reads none that shows nothing, and draws a sheet with none as before", async () => {
    const doc = await withParts("<w:p/>", para(run("   ")));
    expect(doc.left).toEqual([]);
    expect(doc.parts).toBeUndefined();
    expect(doc.frames).toBeUndefined();
    const html = renderToStaticMarkup(createElement(DocxView, { doc }));
    expect(html).not.toContain("data-framed");
    expect(html).not.toContain("docx-header");
  });

  it("#3333: reads the distances the file gives, and Word's half inch where it gives none or too much", async () => {
    const doc = await readDocx(letterDocx());
    expect(doc.frames?.[0]).toMatchObject({ header: 35.4, footer: 35.4, titlePage: true });
    const far = await withParts(para(run("Head")), para(run("Foot")));
    expect(far.frames?.[0]).toMatchObject({ header: 36, footer: 36 });
    const odd = await readDocx(
      zip(
        docxFiles({
          body: para(run("Body")),
          section:
            '<w:sectPr><w:headerReference w:type="default" r:id="rHead"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="20000" w:footer="-5"/></w:sectPr>',
          rels: [["rHead", `${REL}/header`, "header1.xml"]],
          extra: [{ name: "word/header1.xml", data: `<w:hdr ${W}>${para(run("Head"))}</w:hdr>` }],
        }),
      ),
    );
    expect(odd.frames?.[0]).toMatchObject({ header: 36, footer: 36 });
  });

  it("#3333: draws the essay's header and footer on each of its four sheets, each with its own page number", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(longEssayDocx(true, undefined, "course")) }),
    );
    const course = "footer: Field Ecology 204 · Draft for review";
    expect(framesDrawn(html)).toEqual([
      "header: Quill 1",
      course,
      "header: Quill 2",
      course,
      "header: Quill 3",
      course,
      "header: Quill 4",
      course,
    ]);
    // The header starts at its half inch from the top and keeps the body off the inch margin;
    // the footer likewise at the bottom.
    expect(html).toContain(
      "padding:calc(35.4 * var(--docx-pt)) calc(72 * var(--docx-pt)) calc(35.4 * var(--docx-pt)) calc(72 * var(--docx-pt))",
    );
    expect(html).toContain(
      '<div class="docx-header" style="min-height:calc(36.6 * var(--docx-pt))">',
    );
    expect(html).toContain(
      '<div class="docx-footer" style="min-height:calc(36.6 * var(--docx-pt))">',
    );
  });

  it("#3333: draws one header and one footer on the one tall sheet of a file with no breaks, its page number as the file stored it", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(longEssayDocx(false, undefined, "course")) }),
    );
    expect(framesDrawn(html)).toEqual([
      "header: Quill 1",
      "footer: Field Ecology 204 · Draft for review",
    ]);
    expect(html.indexOf("docx-header")).toBeLessThan(html.indexOf("The ravine behind"));
    expect(html.indexOf("docx-footer")).toBeGreaterThan(html.indexOf("when the ferns go"));
  });

  it("#3333: draws the first page's own header and footer where the file asks, and the default on the rest", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(letterDocx()) }),
    );
    expect(framesDrawn(html)).toEqual([
      "header: Alder Creek VolunteersMill Lane Field Station · Alder Creek",
      "footer: A volunteer group of the Alder Creek watershed · alder-creek.example",
      "header: Autumn survey letter, page 2",
      // The count of pages is another field: what the file stored.
      "footer: Page 2 of 3",
      "header: Autumn survey letter, page 3",
      "footer: Page 3 of 3",
    ]);
  });

  it("#3333: draws even pages' own header and footer where the file's settings ask, and the default on odd ones", async () => {
    const doc = await readDocx(bookletDocx());
    expect(doc.evenAndOdd).toBe(true);
    const html = renderToStaticMarkup(createElement(DocxView, { doc }));
    expect(framesDrawn(html)).toEqual([
      "header: Ridge Loop: A Walker's Guide",
      "footer: 1",
      "header: Spring 2027 edition",
      "footer: 2",
      "header: Ridge Loop: A Walker's Guide",
      "footer: 3",
      "header: Spring 2027 edition",
      "footer: 4",
    ]);
    // Without the setting, even pages draw the default, as in Word.
    const { evenAndOdd: _, ...plain } = doc;
    expect(framesDrawn(renderToStaticMarkup(createElement(DocxView, { doc: plain })))).toEqual([
      "header: Ridge Loop: A Walker's Guide",
      "footer: 1",
      "header: Ridge Loop: A Walker's Guide",
      "footer: 2",
      "header: Ridge Loop: A Walker's Guide",
      "footer: 3",
      "header: Ridge Loop: A Walker's Guide",
      "footer: 4",
    ]);
  });

  it("#3333: chooses each sheet's header: the first page's, an even page's, or the default, none where the file gives none", () => {
    const frames = {
      header: 36,
      footer: 36,
      headers: { default: 0, even: 1 },
      footers: { first: 2 },
      titlePage: true as const,
    };
    expect(sheetFrames(frames, { first: true }, 1, true)).toEqual({
      header: undefined,
      footer: 2,
    });
    expect(sheetFrames(frames, { first: false }, 2, true)).toEqual({
      header: 1,
      footer: undefined,
    });
    expect(sheetFrames(frames, { first: false }, 3, true)).toEqual({
      header: 0,
      footer: undefined,
    });
    expect(sheetFrames(frames, { first: false }, 2, false)).toEqual({
      header: 0,
      footer: undefined,
    });
    expect(sheetFrames(undefined, { first: true }, 1, false)).toEqual({});
  });

  it("#3333: carries a kind of header a section doesn't give on from the section before, and drops one it names as empty", async () => {
    const frames = framesFor([
      { kind: "header", type: "default", body: para(run("First section")) },
      { kind: "header", type: "default", body: "<w:p/>" },
    ]);
    const [carried = "", emptied = ""] = frames.refs
      .split("/>")
      .filter(Boolean)
      .map((ref) => `${ref}/>`);
    const doc = await readDocx(
      zip(
        docxFiles({
          body:
            para(run("One"), undefined, sectPr(12240, 15840, 1440, undefined, { refs: carried })) +
            para(run("Two"), undefined, sectPr(12240, 15840, 1440)) +
            para(run("Three")),
          section: sectPr(12240, 15840, 1440, undefined, { refs: emptied }),
          rels: frames.rels,
          extra: frames.extra,
        }),
      ),
    );
    expect(doc.frames?.map((each) => each.headers)).toEqual([{ default: 0 }, { default: 0 }, {}]);
  });

  it("#3333: reads a simple field's page number and leaves every other field as the file stored it", async () => {
    const doc = await withParts(
      para(simpleField("PAGE", "1") + run(" · ") + simpleField('DATE \\@ "d MMMM yyyy"', "3 June")),
      para(field("PAGEREF _Toc1", "9") + run(" · ") + field("FILENAME", "report.docx")),
    );
    expect(doc.parts?.[0]).toEqual([
      {
        kind: "paragraph",
        content: [
          { kind: "page-field", field: "page", text: "1", marks: {} },
          { kind: "text", text: " · 3 June", marks: {} },
        ],
      },
    ]);
    expect(doc.parts?.[1]).toEqual([
      { kind: "paragraph", content: [{ kind: "text", text: "9 · report.docx", marks: {} }] },
    ]);
  });

  it("#3333: counts the pages as the sheets where the file breaks to them, and shows the stored count where it doesn't", async () => {
    const marked = await readDocx(longEssayDocx(true, undefined, "count"));
    expect(marked.parts?.[1]).toEqual([
      {
        kind: "paragraph",
        look: expect.anything(),
        content: [
          { kind: "text", text: "Page ", marks: {} },
          { kind: "page-field", field: "page", text: "1", marks: {} },
          { kind: "text", text: " of ", marks: {} },
          { kind: "page-field", field: "pages", text: "1", marks: {} },
        ],
      },
    ]);
    const footers = (html: string) => framesDrawn(html).filter((line) => line.startsWith("footer"));
    expect(footers(renderToStaticMarkup(createElement(DocxView, { doc: marked })))).toEqual([
      "footer: Page 1 of 4",
      "footer: Page 2 of 4",
      "footer: Page 3 of 4",
      "footer: Page 4 of 4",
    ]);
    // One tall sheet may stand for many pages: the number and the count the file stored.
    const unmarked = await readDocx(longEssayDocx(false, undefined, "count"));
    expect(footers(renderToStaticMarkup(createElement(DocxView, { doc: unmarked })))).toEqual([
      "footer: Page 1 of 1",
    ]);
  });

  it("#3333: draws a heading in a header or footer as a bold paragraph, so the outline lists the body's headings alone", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(letterDocx()) }),
    );
    const header = /<div class="docx-header"[^>]*>(.*?)<\/div>/.exec(html)![1]!;
    expect(header).toMatch(/<p class="docx-p docx-heading[ "]/);
    expect(header).toContain("Alder Creek Volunteers");
    expect(header).not.toMatch(/<h[1-6]/);
    // The headings the outline reads are the body's.
    expect([...html.matchAll(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/g)].map(([, words]) => words)).toEqual([
      "When it runs",
      "What to bring",
      "After the survey",
    ]);
    const css = readFileSync(new URL("../src/work/docx/docx.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.docx \.docx-heading \{\s*font-weight: bold;/);
  });

  /** A document of one sheet, or two with a page break between, whose footer is `footer`. */
  const footed = async (footer: string, breaks: boolean) => {
    const frames = framesFor([{ kind: "footer", type: "default", body: para(footer) }]);
    const doc = await readDocx(
      zip(
        docxFiles({
          body:
            para(run("One")) +
            (breaks ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : "") +
            para(run("Two")),
          section: sectPr(12240, 15840, 1440, undefined, { refs: frames.refs }),
          rels: frames.rels,
          extra: frames.extra,
        }),
      ),
    );
    return framesDrawn(renderToStaticMarkup(createElement(DocxView, { doc })));
  };
  /** A field as some programs write one: its code, and no separator or stored result. */
  const bare = (code: string) =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  /** `IF { inner } > 0 "Report" "Draft"`, its stored result "Report". */
  const ifAround = (inner: string) =>
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> IF </w:instrText></w:r>' +
    inner +
    '<w:r><w:instrText xml:space="preserve"> &gt; 0 "Report" "Draft" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    run("Report") +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

  it("#3333: counts pages with fields written with no stored result where the sheets are known, and shows nothing where they aren't", async () => {
    const footer = run("Page ") + bare("PAGE") + run(" of ") + bare("NUMPAGES");
    expect(await footed(footer, true)).toEqual(["footer: Page 1 of 2", "footer: Page 2 of 2"]);
    // No breaks: nothing stored, so nothing to show for either field.
    expect(await footed(footer, false)).toEqual(["footer: Page  of "]);
  });

  it("#3333: shows only a field's stored result where a page field is part of its instruction, simple or complex", async () => {
    for (const inner of [simpleField("PAGE", "1"), field("PAGE", "1")]) {
      expect(await footed(ifAround(inner), true)).toEqual(["footer: Report", "footer: Report"]);
      expect(await footed(ifAround(inner), false)).toEqual(["footer: Report"]);
    }
  });

  it("#3333: never reads a page number's field in the body: the result the file stored shows", async () => {
    const doc = await read(para(run("Page ") + field("PAGE", "5")));
    expect(doc.blocks).toEqual([
      { kind: "paragraph", content: [{ kind: "text", text: "Page 5", marks: {} }] },
    ]);
  });

  it("#3333: draws a header's picture as the body's are, and still names what it can't draw", async () => {
    // A 1 × 1 PNG.
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      ),
      (char) => char.charCodeAt(0),
    );
    const doc = await readDocx(noticeDocx(png));
    expect(doc.pictures).toHaveLength(1);
    expect(doc.pictures[0]?.type).toBe("image/png");
    expect(doc.parts?.[0]?.[0]).toMatchObject({
      kind: "paragraph",
      content: [
        { kind: "picture", picture: 0, alt: "The crew's mark", width: 24 },
        { kind: "text", text: "  North Ridge Trail Crew", marks: { bold: true } },
      ],
    });
    expect(doc.left).toEqual(["text-boxes"]);
    expect(DOCX_WORDS.left(doc.left)).toBe("This preview leaves out its text boxes.");
  });
});

describe("review: page marks in lists, after sections and in links, and a blank line's spacing", () => {
  it("keeps a numbered item's number on its first words when a mark starts the item", async () => {
    const doc = await read(
      item("one", 2) +
        item("two", 2).replace("<w:r>", "<w:r><w:lastRenderedPageBreak/>") +
        item("three", 2),
    );
    const lists = doc.blocks.filter((block) => block.kind === "list");
    expect(
      lists.flatMap((list) =>
        list.items.map(
          (each) =>
            `${each.label} ${each.content.map((one) => (one.kind === "text" ? one.text : "")).join("")}`,
        ),
      ),
    ).toEqual(["1. one", "2. two", "3. three"]);
    expect(outline(doc).filter((line) => line.startsWith("page"))).toEqual(["page 0"]);
  });

  it("keeps a page-start paragraph's own break after a section that runs on, by its setting or Word's mark, and one page after a section that starts one, its first paragraph in a content control or not", async () => {
    const one = para(run("one"), undefined, sectPr(12240, 15840, 1440));
    for (const [wrap, first] of [
      ["bare", one],
      ["in a content control", `<w:sdt><w:sdtPr/><w:sdtContent>${one}</w:sdtContent></w:sdt>`],
    ] as const)
      for (const [kind, two] of [
        ["set to start a page", para(run("two"), undefined, "<w:pageBreakBefore/>")],
        ["Word's mark", `<w:p>${marked("two")}</w:p>`],
      ] as const)
        for (const type of ["continuous", "nextPage"]) {
          const doc = await read(first + two, { section: sectPr(12240, 15840, 1440, type) });
          const name = `${wrap}, ${kind}, ${type}`;
          // Either way one new page: its own where the section runs on, the section's where not.
          expect(outline(doc), name).toEqual(["one", "page 1", "two"]);
          expect(sheetsOf(doc), name).toHaveLength(2);
        }
  });

  it("splits a link a page splits, with the link on each part", async () => {
    const doc = await readDocx(
      zip(
        docxFiles({
          body: para(
            '<w:hyperlink r:id="rLink">' +
              run("link before ") +
              marked("and after") +
              "</w:hyperlink>",
          ),
          rels: [
            [
              "rLink",
              "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
              "https://trails.example/ridge-loop",
              true,
            ],
          ],
        }),
      ),
    );
    expect(doc.blocks).toEqual([
      {
        kind: "paragraph",
        content: [
          {
            kind: "link",
            href: "https://trails.example/ridge-loop",
            content: [{ kind: "text", text: "link before ", marks: {} }],
          },
        ],
        continues: true,
      },
      { kind: "page", section: 0 },
      {
        kind: "paragraph",
        content: [
          {
            kind: "link",
            href: "https://trails.example/ridge-loop",
            content: [{ kind: "text", text: "and after", marks: {} }],
          },
        ],
        continued: true,
      },
    ]);
  });

  it("drops a blank line's space toward neighbours of its style under contextual spacing, and keeps the line", async () => {
    const doc = await read(
      [
        para(run("Above"), "Item"),
        '<w:p><w:pPr><w:pStyle w:val="Item"/></w:pPr></w:p>',
        para(run("Below"), "Item"),
      ].join(""),
      {
        styles:
          '<w:style w:type="paragraph" w:styleId="Item"><w:name w:val="Item"/><w:pPr><w:contextualSpacing/><w:spacing w:before="120" w:after="120"/></w:pPr></w:style>',
      },
    );
    expect(doc.blocks.map((block) => block.kind)).toEqual(["paragraph", "paragraph", "paragraph"]);
    expect(looks(doc)).toEqual([{ before: 6 }, {}, { after: 6 }]);
  });
});
