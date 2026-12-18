// A Word document's preview reads what its styles set (#3343): bold and italic from paragraph and
// character styles, each list level's indents from its numbering, and each table's borders, all as
// bounded numbers and named choices. The documents are made up (docx-fixtures.ts).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readDocx, type Block, type ListBlock } from "../src/work/docx/docx.ts";
import { DocxView } from "../src/work/docx/DocxView.tsx";
import {
  borderedTablesDocx,
  docxFiles,
  numberedListDocx,
  para,
  run,
  stylesWith,
  styledEssayDocx,
  zip,
} from "./docx-fixtures.ts";

/** Each run of text's words and its bold and italic, in order, over every paragraph. */
const runs = (blocks: Block[]) =>
  blocks.flatMap((block) =>
    block.kind === "paragraph" || block.kind === "heading"
      ? block.content.flatMap((each) =>
          each.kind === "text"
            ? [
                {
                  text: each.text,
                  ...(each.marks.bold ? { bold: true } : {}),
                  ...(each.marks.italic ? { italic: true } : {}),
                },
              ]
            : [],
        )
      : [],
  );

describe("#3343: bold and italic from styles", () => {
  it("#3343: reads bold and italic from character and paragraph styles, and a style that turns bold off", async () => {
    const doc = await readDocx(styledEssayDocx());
    const all = runs(doc.blocks);
    const find = (start: string) => all.find((each) => each.text.startsWith(start));
    expect(find("Moss on the North Wall")).toEqual({ text: "Moss on the North Wall", bold: true });
    expect(find("A season of counts")).toMatchObject({ italic: true });
    expect(find("forty square metres")).toEqual({ text: "forty square metres", bold: true });
    expect(find("as far as anyone remembers")).toEqual({
      text: "as far as anyone remembers",
      italic: true,
    });
    expect(find("What the counts show")).toEqual({
      text: "What the counts show",
      bold: true,
      italic: true,
    });
    expect(find("A wall that stays damp")).toMatchObject({ italic: true });
    expect(find("The crew's lead note")).toMatchObject({ bold: true });
    expect(find("The same note")).toEqual({
      text: "The same note in a style based on it that turns bold off.",
    });
  });

  it("#3343: a run's own setting wins over its styles', on or off", async () => {
    const styles = stylesWith(
      "",
      '<w:style w:type="paragraph" w:styleId="Loud"><w:name w:val="Loud"/><w:rPr><w:b/><w:i/></w:rPr></w:style>' +
        '<w:style w:type="character" w:styleId="Quiet"><w:name w:val="Quiet"/><w:rPr><w:i w:val="false"/></w:rPr></w:style>',
    );
    const doc = await readDocx(
      zip(
        docxFiles({
          styles,
          body: para(
            run("both ") +
              '<w:r><w:rPr><w:rStyle w:val="Quiet"/></w:rPr><w:t xml:space="preserve">bold only </w:t></w:r>' +
              '<w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t xml:space="preserve">italic only</w:t></w:r>',
            "Loud",
          ),
        }),
      ),
    );
    expect(runs(doc.blocks)).toEqual([
      { text: "both ", bold: true, italic: true },
      { text: "bold only ", bold: true },
      { text: "italic only", italic: true },
    ]);
  });
});

describe("#3343: list levels at their numbering's indents", () => {
  it("#3343: reads each level's indent and hanging, and an item's own indent over its level's", async () => {
    const doc = await readDocx(numberedListDocx());
    const lists = doc.blocks.filter((block): block is ListBlock => block.kind === "list");
    const [work, bring] = lists;
    expect(work!.items.map((item) => item.indent)).toEqual([
      { start: 36, hanging: 18 },
      { start: 36, hanging: 18 },
      { start: 72, hanging: 36 },
    ]);
    expect(work!.items[0]!.lists[0]!.items[0]!.indent).toEqual({ start: 72, hanging: 18 });
    expect(work!.items[0]!.lists[0]!.items[1]!.lists[0]!.items[0]!.indent).toEqual({
      start: 108,
      hanging: 27,
    });
    expect(bring!.items[0]!.indent).toEqual({ start: 18, hanging: 18 });
  });

  async function itemIndent(attributes: string) {
    const numbering = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">
        <w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>
        <w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>
      </w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    </w:numbering>`;
    const body = para(
      run("First"),
      undefined,
      `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind ${attributes}/>`,
    );
    const doc = await readDocx(zip(docxFiles({ body, numbering })));
    return (doc.blocks[0] as ListBlock).items[0]!.indent;
  }

  it("#3343: a hanging indent alone keeps the numbering level's text position", async () => {
    expect(await itemIndent('w:hanging="180"')).toEqual({ start: 36, hanging: 9 });
    expect(await itemIndent('w:hanging="0"')).toEqual({ start: 36, hanging: 0 });
  });

  it("#3343: a left indent alone keeps the numbering level's hanging indent", async () => {
    expect(await itemIndent('w:left="1440"')).toEqual({ start: 72, hanging: 18 });
    expect(await itemIndent('w:start="0"')).toEqual({ start: 0, hanging: 18 });
  });

  it("#3343: draws an indented list's items where their numbers start, and the plain lists as before", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(numberedListDocx()) }),
    );
    expect(html).toContain('<ol class="docx-list" style="padding-left:0">');
    expect(html).toContain('<li style="margin-left:calc(18 * var(--docx-pt))">');
    expect(html).toContain('<span class="docx-label" style="min-width:calc(18 * var(--docx-pt))">');
    // A list whose numbering gives no indents keeps the quarter inch a level.
    const plain = await readDocx(
      zip(
        docxFiles({
          body: para(
            run("one"),
            undefined,
            '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>',
          ),
        }),
      ),
    );
    const list = plain.blocks[0] as ListBlock;
    expect(list.items[0]!.indent).toBeUndefined();
    expect(renderToStaticMarkup(createElement(DocxView, { doc: plain }))).toContain(
      '<ol class="docx-list"><li>',
    );
  });
});

describe("#3343: table borders", () => {
  it("#3343: reads a table's borders from its style and its own settings, and a cell's own", async () => {
    const doc = await readDocx(borderedTablesDocx());
    const tables = doc.blocks.filter(
      (block): block is Extract<Block, { kind: "table" }> => block.kind === "table",
    );
    const solid = { line: "solid", width: 0.5 };
    expect(tables[0]!.borders).toEqual({
      top: solid,
      left: solid,
      bottom: solid,
      right: solid,
      insideH: solid,
      insideV: solid,
    });
    const none = { line: "none", width: 0 };
    expect(tables[1]!.borders).toEqual({
      top: { line: "solid", width: 2.25 },
      bottom: { line: "solid", width: 2.25 },
      left: none,
      right: none,
      insideH: none,
      insideV: none,
    });
    expect(tables[1]!.rows[0]!.cells[0]!.borders).toEqual({ bottom: { line: "solid", width: 1 } });
    expect(tables[3]!.borders).toMatchObject({
      top: { line: "double", width: 0.75 },
      insideH: { line: "dotted", width: 0.5 },
    });
  });

  const cell = (edge = "", span = 1) =>
    `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/><w:tcBorders>${edge}</w:tcBorders></w:tcPr><w:p/></w:tc>`;

  async function cellStyles(...rows: string[]) {
    const body = `<w:tbl><w:tblPr><w:tblBorders>
      <w:insideH w:val="single" w:sz="16"/><w:insideV w:val="single" w:sz="16"/>
    </w:tblBorders></w:tblPr>${rows.map((row) => `<w:tr>${row}</w:tr>`).join("")}</w:tbl>`;
    const doc = await readDocx(zip(docxFiles({ body })));
    const html = renderToStaticMarkup(createElement(DocxView, { doc }));
    return [...html.matchAll(/<td[^>]*style="([^"]+)"/g)].map((match) => match[1]!);
  }

  it("#3343: a cell's bottom edge beats the next row's table line across its span", async () => {
    const styles = await cellStyles(
      cell('<w:bottom w:val="dotted" w:sz="4"/>', 2) + cell(),
      cell() + cell() + cell(),
    );
    expect(styles[0]).toContain("border-bottom:max(1px, calc(0.5 * var(--docx-pt))) dotted");
    expect(styles[2]).toContain("border-top:none");
    expect(styles[3]).toContain("border-top:none");
    expect(styles[4]).toContain("border-top:max(1px, calc(2 * var(--docx-pt))) solid");
  });

  it("#3343: a cell's left edge beats the preceding column's table line, even when cleared", async () => {
    const styles = await cellStyles(
      cell() + cell('<w:left w:val="dashed" w:sz="4"/>') + cell('<w:left w:val="nil"/>'),
    );
    expect(styles[0]).toContain("border-right:none");
    expect(styles[1]).toContain("border-left:max(1px, calc(0.5 * var(--docx-pt))) dashed");
    expect(styles[1]).toContain("border-right:none");
    expect(styles[2]).toContain("border-left:none");
  });

  it("#3343: top and right overrides suppress only the shared table lines they touch", async () => {
    const styles = await cellStyles(
      cell("", 2),
      cell('<w:top w:val="nil"/><w:right w:val="dotted" w:sz="4"/>') + cell(),
    );
    expect(styles[0]).toContain("border-bottom:none");
    expect(styles[1]).toContain("border-top:none");
    expect(styles[1]).toContain("border-right:max(1px, calc(0.5 * var(--docx-pt))) dotted");
    expect(styles[2]).toContain("border-left:none");
    expect(styles[2]).toContain("border-top:max(1px, calc(2 * var(--docx-pt))) solid");
  });

  /** The line two cells' sides draw where they meet, as collapsed borders decide it. */
  const meeting = (style: string, upperSide: string, other: string, lowerSide: string) => {
    const side = (css: string, name: string) =>
      new RegExp(`border-${name}:([^;]+)`).exec(css)?.[1] ?? "none";
    const [a, b] = [side(style, upperSide), side(other, lowerSide)];
    if (a === "hidden" || b === "hidden") return "none";
    return a === "none" ? b : a;
  };

  it("#3343: decides the line between rows per segment where cells span the grid differently", async () => {
    // [2, 1] over [1, 2]: only the top right cell clears its bottom, only the bottom left its top.
    const [wide, right, left, wideBelow] = await cellStyles(
      cell("", 2) + cell('<w:bottom w:val="nil"/>'),
      cell('<w:top w:val="nil"/>') + cell("", 2),
    );
    // Left: cleared by the bottom left cell's top.
    expect(meeting(wide!, "bottom", left!, "top")).toBe("none");
    // Middle: neither cell that meets there cleared it, so the table line stays.
    expect(meeting(wide!, "bottom", wideBelow!, "top")).toBe(
      "max(1px, calc(2 * var(--docx-pt))) solid var(--text)",
    );
    // Right: cleared by the top right cell's bottom.
    expect(meeting(right!, "bottom", wideBelow!, "top")).toBe("none");
  });

  it("#3343: draws a table's borders where its file gives them, and none where it gives none", async () => {
    const html = renderToStaticMarkup(
      createElement(DocxView, { doc: await readDocx(borderedTablesDocx()) }),
    );
    expect(html).toContain("border-top:max(1px, calc(2.25 * var(--docx-pt))) solid var(--text)");
    expect(html).toContain("border-top:max(3px, calc(0.75 * var(--docx-pt))) double var(--text)");
    expect(html).toContain("border-left:none");
    const plain = renderToStaticMarkup(
      createElement(DocxView, {
        doc: {
          blocks: [
            {
              kind: "table",
              rows: [{ header: false, cells: [{ span: 1, blocks: [] }] }],
            },
          ],
          notes: [],
          pictures: [],
          left: [],
          cut: false,
          sections: [{ width: 612, height: 792, top: 72, right: 72, bottom: 72, left: 72 }],
        },
      }),
    );
    // No border of its own, and the sheet's cells draw none: as Word shows it.
    expect(plain).toContain("<td></td>");
    const css = readFileSync(new URL("../src/work/docx/docx.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.docx \.docx-sheet \.table-wrap :is\(td, th\) \{[^}]*border: none;/);
    expect(css).not.toMatch(/\.table-wrap :is\(td, th\) \{[^}]*border: 1px/);
    const tables = (await readDocx(borderedTablesDocx())).blocks.filter(
      (block): block is Extract<Block, { kind: "table" }> => block.kind === "table",
    );
    expect(tables).toHaveLength(5);
    expect(tables[4]!.borders).toBeUndefined();
    expect(tables[4]!.rows.every((row) => row.cells.every((cell) => !cell.borders))).toBe(true);
  });

  it("#3343: reads a border's kind only from the kinds it knows and its width within twelve points", async () => {
    const body =
      '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="&lt;script&gt;" w:sz="99999"/><w:bottom w:val="wave" w:sz="-4"/></w:tblBorders></w:tblPr><w:tr><w:tc>' +
      para(run("cell")) +
      "</w:tc></w:tr></w:tbl>";
    const doc = await readDocx(zip(docxFiles({ body })));
    expect((doc.blocks[0] as Extract<Block, { kind: "table" }>).borders).toEqual({
      top: { line: "solid", width: 0.5 },
      bottom: { line: "solid", width: 0.5 },
    });
  });
});
